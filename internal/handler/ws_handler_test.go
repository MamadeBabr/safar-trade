package handler_test

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/hossen/safar-trade/internal/handler"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/service"
	"github.com/hossen/safar-trade/internal/ws"
)

type mockAuthService struct {
	validateFn func(token string) (*service.JWTClaims, error)
}

func (m *mockAuthService) Register(ctx context.Context, req model.RegisterRequest, userAgent, ip string) (*model.AuthResponse, error) {
	return nil, nil
}
func (m *mockAuthService) Login(ctx context.Context, req model.LoginRequest, userAgent, ip string) (*model.AuthResponse, error) {
	return nil, nil
}
func (m *mockAuthService) RefreshToken(ctx context.Context, req model.RefreshTokenRequest, userAgent, ip string) (*model.TokenPair, error) {
	return nil, nil
}
func (m *mockAuthService) Logout(ctx context.Context, refreshToken string, userID int64) error {
	return nil
}
func (m *mockAuthService) ValidateAccessToken(token string) (*service.JWTClaims, error) {
	if m.validateFn != nil {
		return m.validateFn(token)
	}
	return nil, service.ErrInvalidToken
}

type mockSubscriptionService struct {
	hasActiveFn func(ctx context.Context, userID int64) (bool, error)
}

func (m *mockSubscriptionService) ListPackages(ctx context.Context) ([]model.PackageResponse, error) {
	return nil, nil
}
func (m *mockSubscriptionService) GetActiveSubscription(ctx context.Context, userID int64) (*model.SubscriptionResponse, error) {
	return nil, nil
}
func (m *mockSubscriptionService) Subscribe(ctx context.Context, userID int64, req model.SubscribeRequest) (*model.SubscriptionResponse, error) {
	return nil, nil
}
func (m *mockSubscriptionService) Cancel(ctx context.Context, userID int64) error {
	return nil
}
func (m *mockSubscriptionService) HasActiveSubscription(ctx context.Context, userID int64) (bool, error) {
	if m.hasActiveFn != nil {
		return m.hasActiveFn(ctx, userID)
	}
	return false, nil
}

func TestWSHandler_HandshakeAuth(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	authSvc := &mockAuthService{
		validateFn: func(token string) (*service.JWTClaims, error) {
			if token == "valid-pro-token" {
				return &service.JWTClaims{UserID: 1, Email: "pro@example.com"}, nil
			}
			if token == "valid-free-token" {
				return &service.JWTClaims{UserID: 2, Email: "free@example.com"}, nil
			}
			return nil, service.ErrInvalidToken
		},
	}

	subSvc := &mockSubscriptionService{
		hasActiveFn: func(ctx context.Context, userID int64) (bool, error) {
			return userID == 1, nil // Only User 1 has active subscription
		},
	}

	wsHandler := handler.NewWSHandler(hub, authSvc, subSvc, logger, "*")
	mux := http.NewServeMux()
	wsHandler.RegisterRoutes(mux)

	server := httptest.NewServer(mux)
	defer server.Close()

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/v1/ws"

	// 1. Connection without token -> 401 Unauthorized
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil {
		t.Fatal("expected handshake to fail without token")
	}
	if resp != nil && resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("expected 401 Unauthorized, got %d", resp.StatusCode)
	}

	// 2. Connection with free user (no subscription) -> 403 Forbidden
	_, resp, err = websocket.DefaultDialer.Dial(wsURL+"?token=valid-free-token", nil)
	if err == nil {
		t.Fatal("expected handshake to fail for unsubscribed user")
	}
	if resp != nil && resp.StatusCode != http.StatusForbidden {
		t.Errorf("expected 403 Forbidden, got %d", resp.StatusCode)
	}

	// 3. Connection with pro user (active subscription) -> 101 Switching Protocols
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL+"?token=valid-pro-token", nil)
	if err != nil {
		t.Fatalf("expected successful handshake for pro user, got error: %v", err)
	}
	defer conn.Close()

	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Errorf("expected 101 Switching Protocols, got %d", resp.StatusCode)
	}

	// Read initial welcome event
	var welcomeEvent ws.ServerEvent
	if err := conn.ReadJSON(&welcomeEvent); err != nil {
		t.Fatalf("failed to read welcome event: %v", err)
	}
	if welcomeEvent.Type != "status" {
		t.Errorf("expected event type 'status', got %s", welcomeEvent.Type)
	}

	// 4. Send subscribe command
	subscribeCmd := ws.ClientCommand{
		Action: "subscribe",
		Topics: []string{"candles:BTCUSDT:1m", "alerts"},
	}
	if err := conn.WriteJSON(subscribeCmd); err != nil {
		t.Fatalf("failed to send subscribe command: %v", err)
	}

	// Read subscription confirmation
	var statusEvent ws.ServerEvent
	if err := conn.ReadJSON(&statusEvent); err != nil {
		t.Fatalf("failed to read status confirmation: %v", err)
	}
	if statusEvent.Type != "status" {
		t.Errorf("expected status event, got %s", statusEvent.Type)
	}

	// 5. Broadcast a candle and verify receipt
	candleData := map[string]any{
		"symbol": "BTCUSDT",
		"price":  "65000",
	}
	hub.BroadcastCandle("BTCUSDT", "1m", candleData)

	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var candleEvent ws.ServerEvent
	if err := conn.ReadJSON(&candleEvent); err != nil {
		t.Fatalf("failed to read broadcast candle event: %v", err)
	}
	if candleEvent.Type != "candle" || candleEvent.Topic != "candles:BTCUSDT:1m" {
		t.Errorf("unexpected candle event: %+v", candleEvent)
	}

	// 6. Broadcast an alert and verify receipt
	hub.BroadcastAlert("warning", "Economic Alert", "CPI in 10 mins", nil)

	var alertEvent ws.ServerEvent
	if err := conn.ReadJSON(&alertEvent); err != nil {
		t.Fatalf("failed to read broadcast alert event: %v", err)
	}
	if alertEvent.Type != "alert" || alertEvent.Topic != "alerts" {
		t.Errorf("unexpected alert event: %+v", alertEvent)
	}
}

func TestWSHandler_OriginChecking(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	authSvc := &mockAuthService{
		validateFn: func(token string) (*service.JWTClaims, error) {
			return &service.JWTClaims{UserID: 1, Email: "pro@example.com"}, nil
		},
	}
	subSvc := &mockSubscriptionService{
		hasActiveFn: func(ctx context.Context, userID int64) (bool, error) {
			return true, nil
		},
	}

	tests := []struct {
		name           string
		allowedOrigins string
		originHeader   string // empty string omits Origin header; "SAME_ORIGIN" uses server.URL
		wantAllowed    bool
	}{
		{
			name:           "wildcard allows cross-origin",
			allowedOrigins: "*",
			originHeader:   "https://anywhere.example.com",
			wantAllowed:    true,
		},
		{
			name:           "empty allowedOrigins rejects cross-origin",
			allowedOrigins: "",
			originHeader:   "https://evil.example.com",
			wantAllowed:    false,
		},
		{
			name:           "empty allowedOrigins allows same-origin",
			allowedOrigins: "",
			originHeader:   "SAME_ORIGIN",
			wantAllowed:    true,
		},
		{
			name:           "comma-separated list allows listed origin",
			allowedOrigins: "https://app.safar.trade, https://admin.safar.trade",
			originHeader:   "https://admin.safar.trade",
			wantAllowed:    true,
		},
		{
			name:           "comma-separated list allows same-origin",
			allowedOrigins: "https://app.safar.trade, https://admin.safar.trade",
			originHeader:   "SAME_ORIGIN",
			wantAllowed:    true,
		},
		{
			name:           "comma-separated list rejects unlisted origin",
			allowedOrigins: "https://app.safar.trade, https://admin.safar.trade",
			originHeader:   "https://evil.example.com",
			wantAllowed:    false,
		},
		{
			name:           "null origin is rejected when not wildcard",
			allowedOrigins: "https://app.safar.trade",
			originHeader:   "null",
			wantAllowed:    false,
		},
		{
			name:           "omitted origin header is allowed",
			allowedOrigins: "https://app.safar.trade",
			originHeader:   "",
			wantAllowed:    true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			wsHandler := handler.NewWSHandler(hub, authSvc, subSvc, logger, tc.allowedOrigins)
			mux := http.NewServeMux()
			wsHandler.RegisterRoutes(mux)

			server := httptest.NewServer(mux)
			defer server.Close()

			wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/v1/ws?token=valid"

			hdr := http.Header{}
			if tc.originHeader == "SAME_ORIGIN" {
				hdr.Set("Origin", server.URL)
			} else if tc.originHeader != "" {
				hdr.Set("Origin", tc.originHeader)
			}

			conn, resp, err := websocket.DefaultDialer.Dial(wsURL, hdr)
			if tc.wantAllowed {
				if err != nil {
					t.Fatalf("expected connection to be allowed, got error: %v", err)
				}
				_ = conn.Close()
			} else {
				if err == nil {
					_ = conn.Close()
					t.Fatal("expected origin to be rejected, but dial succeeded")
				}
				if resp != nil && resp.StatusCode != http.StatusForbidden {
					t.Fatalf("expected 403 Forbidden for rejected origin, got %d", resp.StatusCode)
				}
			}
		})
	}
}

func TestWSHandler_SubscriptionExpiryDisconnect(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	var subActive atomic.Bool
	subActive.Store(true)

	authSvc := &mockAuthService{
		validateFn: func(token string) (*service.JWTClaims, error) {
			return &service.JWTClaims{UserID: 7, Email: "sub@example.com"}, nil
		},
	}
	subSvc := &mockSubscriptionService{
		hasActiveFn: func(ctx context.Context, userID int64) (bool, error) {
			return subActive.Load(), nil
		},
	}

	wsHandler := handler.NewWSHandler(hub, authSvc, subSvc, logger, "*")
	wsHandler.SetSubCheckInterval(25 * time.Millisecond)

	mux := http.NewServeMux()
	wsHandler.RegisterRoutes(mux)

	server := httptest.NewServer(mux)
	defer server.Close()

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/api/v1/ws?token=valid"
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("failed to connect: %v", err)
	}
	defer conn.Close()

	// Read welcome message.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var welcome ws.ServerEvent
	if err := conn.ReadJSON(&welcome); err != nil {
		t.Fatalf("failed to read welcome message: %v", err)
	}

	// While active, connection should stay open and respond to ping.
	time.Sleep(60 * time.Millisecond)
	if err := conn.WriteJSON(ws.ClientCommand{Action: "ping"}); err != nil {
		t.Fatalf("failed to send ping while subscription active: %v", err)
	}
	var pong ws.ServerEvent
	if err := conn.ReadJSON(&pong); err != nil {
		t.Fatalf("failed to read pong while subscription active: %v", err)
	}
	if pong.Type != "pong" {
		t.Fatalf("expected pong, got %+v", pong)
	}

	// Expire subscription: periodic re-check should notify and close connection.
	subActive.Store(false)

	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var disconnectEv ws.ServerEvent
	if err := conn.ReadJSON(&disconnectEv); err != nil {
		t.Fatalf("expected disconnect error message upon subscription expiry, got: %v", err)
	}
	if disconnectEv.Type != "error" || !strings.Contains(strings.ToLower(disconnectEv.Message), "subscription") {
		t.Fatalf("unexpected disconnect event: %+v", disconnectEv)
	}

	// Subsequent read should fail because the server closed the connection.
	var afterClose ws.ServerEvent
	if err := conn.ReadJSON(&afterClose); err == nil {
		t.Fatalf("expected connection to be closed after expiry, but read succeeded: %+v", afterClose)
	}
}
