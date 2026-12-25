package handler

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"github.com/hossen/safar-trade/internal/service"
	"github.com/hossen/safar-trade/internal/ws"
)

const defaultSubCheckInterval = 30 * time.Second

// WSHandler manages WebSocket upgrade requests and subscription authentication.
type WSHandler struct {
	hub              *ws.Hub
	authService      service.AuthService
	subService       service.SubscriptionService
	logger           *slog.Logger
	allowedOrigins   string
	upgrader         websocket.Upgrader
	subCheckInterval atomic.Int64
}

// NewWSHandler creates a new WebSocket handler instance.
// allowedOrigins configures CORS origin checking ("*" allows all; otherwise same-origin or comma-separated list).
func NewWSHandler(
	hub *ws.Hub,
	authService service.AuthService,
	subService service.SubscriptionService,
	logger *slog.Logger,
	allowedOrigins string,
) *WSHandler {
	h := &WSHandler{
		hub:            hub,
		authService:    authService,
		subService:     subService,
		logger:         logger,
		allowedOrigins: strings.TrimSpace(allowedOrigins),
	}
	h.subCheckInterval.Store(int64(defaultSubCheckInterval))
	h.upgrader = websocket.Upgrader{
		ReadBufferSize:  1024,
		WriteBufferSize: 1024,
		CheckOrigin: func(r *http.Request) bool {
			return isAllowedWSOrigin(r, h.allowedOrigins)
		},
	}
	return h
}

// SetSubCheckInterval configures how frequently active connections re-check subscription status.
func (h *WSHandler) SetSubCheckInterval(d time.Duration) {
	if d > 0 {
		h.subCheckInterval.Store(int64(d))
	}
}

func isAllowedWSOrigin(r *http.Request, allowedOrigins string) bool {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" {
		// Non-browser clients typically omit Origin; allow same-origin/non-CORS requests.
		return true
	}

	if allowedOrigins == "*" {
		return true
	}

	originURL, err := url.Parse(origin)
	if err != nil || originURL.Host == "" {
		return false
	}

	// Same-origin match
	if strings.EqualFold(originURL.Host, r.Host) {
		return true
	}

	// Comma-separated allowed origins match
	if allowedOrigins != "" {
		normalizedOrigin := strings.TrimRight(origin, "/")
		for _, entry := range strings.Split(allowedOrigins, ",") {
			allowed := strings.TrimSpace(entry)
			if allowed == "" {
				continue
			}
			if allowed == "*" {
				return true
			}
			if strings.Contains(allowed, "://") {
				if strings.EqualFold(normalizedOrigin, strings.TrimRight(allowed, "/")) {
					return true
				}
			} else if strings.EqualFold(originURL.Host, allowed) {
				return true
			}
		}
	}

	return false
}

// ServeHTTP handles the WebSocket handshake, JWT validation, and subscription status check.
func (h *WSHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// 1. Extract JWT token from query parameter "?token=" or "Authorization" header
	tokenStr := r.URL.Query().Get("token")
	if tokenStr == "" {
		authHeader := r.Header.Get("Authorization")
		if parts := strings.SplitN(authHeader, " ", 2); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			tokenStr = parts[1]
		}
	}

	if tokenStr == "" {
		WriteError(w, http.StatusUnauthorized, "missing authentication token: provide ?token=<jwt> or Authorization header", nil)
		return
	}

	// 2. Validate JWT token
	claims, err := h.authService.ValidateAccessToken(tokenStr)
	if err != nil {
		WriteError(w, http.StatusUnauthorized, "invalid or expired access token", nil)
		return
	}

	// 3. Verify active subscription (cached in Redis with PostgreSQL fallback)
	hasActive, err := h.subService.HasActiveSubscription(r.Context(), claims.UserID)
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "failed to verify subscription status", nil)
		return
	}

	if !hasActive {
		WriteError(w, http.StatusForbidden, "active subscription required to connect to realtime stream", map[string]string{
			"reason": "subscription_required",
			"action": "please subscribe to an active plan at /api/v1/packages",
		})
		return
	}

	// 4. Upgrade HTTP connection to WebSocket
	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		h.logger.Error("failed to upgrade websocket connection", slog.Any("error", err), slog.Int64("user_id", claims.UserID))
		return
	}

	// 5. Register client with Hub and launch read/write worker pumps
	client := ws.NewClient(h.hub, conn, claims.UserID, h.logger)
	h.hub.Register(client)

	// Send initial welcome status event
	client.SendEvent(ws.NewServerEvent(
		"status",
		"",
		map[string]any{
			"user_id":   claims.UserID,
			"role":      claims.Role,
			"protocols": []string{"subscribe", "unsubscribe", "ping"},
			"topics":    []string{"candles:<symbol>:<timeframe>", "alerts"},
		},
		"connected to safar-trade realtime streaming service",
	))

	go client.WritePump()
	go client.ReadPump()
	go h.monitorSubscription(client, claims.UserID)
}

func (h *WSHandler) monitorSubscription(client *ws.Client, userID int64) {
	interval := time.Duration(h.subCheckInterval.Load())
	if interval <= 0 {
		interval = defaultSubCheckInterval
	}

	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-client.Done():
			return
		case <-ticker.C:
			checkCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			hasActive, err := h.subService.HasActiveSubscription(checkCtx, userID)
			cancel()

			if err != nil {
				if h.logger != nil {
					h.logger.Warn("failed to re-check subscription status for websocket client",
						slog.Any("error", err),
						slog.Int64("user_id", userID),
					)
				}
				continue
			}

			if !hasActive {
				const reason = "subscription expired or no longer active"
				if h.logger != nil {
					h.logger.Info("closing websocket connection due to inactive subscription",
						slog.Int64("user_id", userID),
					)
				}
				h.hub.DisconnectUser(userID, reason)
				if !client.IsClosed() {
					client.Disconnect(reason)
				}
				return
			}
		}
	}
}

// RegisterRoutes attaches the WebSocket endpoint to the HTTP multiplexer.
func (h *WSHandler) RegisterRoutes(mux *http.ServeMux) {
	mux.Handle("GET /api/v1/ws", h)
}
