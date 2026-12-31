package ws_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/hossen/safar-trade/internal/ws"
)

func waitUntil(t *testing.T, timeout time.Duration, cond func() bool, msg string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("timed out waiting for condition: %s", msg)
}

func TestHub_RegisterAndBroadcast(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	go hub.Run(ctx)

	// Verify initial client count
	if hub.ClientCount() != 0 {
		t.Fatalf("expected 0 clients, got %d", hub.ClientCount())
	}

	// Test broadcast does not panic with 0 clients
	hub.Broadcast("candles:BTCUSDT:1m", map[string]string{"price": "65000"})
	hub.BroadcastAlert("warning", "Test Alert", "This is a test", nil)

	time.Sleep(10 * time.Millisecond)
}

func TestHub_AlertPayload(t *testing.T) {
	alert := ws.AlertPayload{
		Level:    "high",
		Title:    "CPI Announcement",
		Message:  "CPI in 15 mins",
		Category: "economic_calendar",
	}

	if alert.Level != "high" {
		t.Errorf("expected level 'high', got %s", alert.Level)
	}

	event := ws.NewServerEvent("alert", "alerts", alert, "")
	if event.Type != "alert" {
		t.Errorf("expected type 'alert', got %s", event.Type)
	}
	if event.Timestamp == 0 {
		t.Errorf("expected non-zero timestamp")
	}
}

func TestHub_FIFOSubUnsubOrdering(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	client := ws.NewClient(hub, nil, 1, logger)
	hub.Register(client)
	waitUntil(t, time.Second, func() bool { return hub.ClientCount() == 1 }, "client registered")

	const topic = "candles:BTCUSDT:1m"
	for i := 0; i < 200; i++ {
		// Unsubscribe then immediately re-subscribe: must end subscribed in FIFO order.
		hub.Subscribe(client, topic)
		hub.Unsubscribe(client, topic)
		hub.Subscribe(client, topic)

		sentinelSub := fmt.Sprintf("sentinel-sub-%d", i)
		hub.Subscribe(client, sentinelSub)
		waitUntil(t, time.Second, func() bool {
			return hub.IsSubscribed(client, sentinelSub)
		}, "sentinel sub processed")

		if !hub.IsSubscribed(client, topic) {
			t.Fatalf("iteration %d: expected client to remain subscribed after unsub+sub", i)
		}

		// Subscribe then immediately unsubscribe: must end unsubscribed in FIFO order.
		hub.Unsubscribe(client, topic)
		sentinelUnsub := fmt.Sprintf("sentinel-unsub-%d", i)
		hub.Subscribe(client, sentinelUnsub)
		waitUntil(t, time.Second, func() bool {
			return hub.IsSubscribed(client, sentinelUnsub)
		}, "sentinel unsub processed")

		if hub.IsSubscribed(client, topic) {
			t.Fatalf("iteration %d: expected client to be unsubscribed after sub+unsub", i)
		}
	}
}

func TestHub_DisconnectUser(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid, err := strconv.ParseInt(r.URL.Query().Get("user_id"), 10, 64)
		if err != nil {
			http.Error(w, "bad user_id", http.StatusBadRequest)
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		client := ws.NewClient(hub, conn, uid, logger)
		hub.Register(client)
		go client.WritePump()
		go client.ReadPump()
	}))
	defer server.Close()

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http")

	// Connect two sessions for user 42 and one session for user 99.
	conn42a, _, err := websocket.DefaultDialer.Dial(wsURL+"?user_id=42", nil)
	if err != nil {
		t.Fatalf("dial 42a: %v", err)
	}
	defer conn42a.Close()

	conn42b, _, err := websocket.DefaultDialer.Dial(wsURL+"?user_id=42", nil)
	if err != nil {
		t.Fatalf("dial 42b: %v", err)
	}
	defer conn42b.Close()

	conn99, _, err := websocket.DefaultDialer.Dial(wsURL+"?user_id=99", nil)
	if err != nil {
		t.Fatalf("dial 99: %v", err)
	}
	defer conn99.Close()

	waitUntil(t, 2*time.Second, func() bool {
		return hub.ClientCount() == 3 && hub.UserClientCount(42) == 2 && hub.UserClientCount(99) == 1
	}, "all 3 clients registered")

	// Subscribe user 99 to alerts to ensure unrelated users stay connected.
	if err := conn99.WriteJSON(ws.ClientCommand{Action: "subscribe", Topics: []string{"alerts"}}); err != nil {
		t.Fatalf("subscribe 99: %v", err)
	}
	var subAck ws.ServerEvent
	_ = conn99.SetReadDeadline(time.Now().Add(2 * time.Second))
	if err := conn99.ReadJSON(&subAck); err != nil {
		t.Fatalf("read sub ack 99: %v", err)
	}

	// Disconnecting a user with no active connections should be a safe no-op.
	hub.DisconnectUser(999, "no active connections")

	// Disconnect user 42 with a reason.
	const reason = "subscription canceled by user"
	hub.DisconnectUser(42, reason)

	for i, c := range []*websocket.Conn{conn42a, conn42b} {
		_ = c.SetReadDeadline(time.Now().Add(2 * time.Second))
		var ev ws.ServerEvent
		if err := c.ReadJSON(&ev); err != nil {
			t.Fatalf("conn42[%d] expected disconnect notification, got error: %v", i, err)
		}
		if ev.Type != "error" || ev.Message != reason {
			t.Fatalf("conn42[%d] unexpected disconnect event: %+v", i, ev)
		}

		// Connection must subsequently close.
		var extra ws.ServerEvent
		if err := c.ReadJSON(&extra); err == nil {
			t.Fatalf("conn42[%d] expected connection to be closed, but read succeeded: %+v", i, extra)
		}
	}

	waitUntil(t, 2*time.Second, func() bool {
		return hub.UserClientCount(42) == 0 && hub.ClientCount() == 1 && hub.UserClientCount(99) == 1
	}, "user 42 removed and user 99 intact")

	// User 99 still receives broadcasts.
	hub.BroadcastAlert("info", "Still Connected", "User 99 remains active", nil)
	_ = conn99.SetReadDeadline(time.Now().Add(2 * time.Second))
	var alertEv ws.ServerEvent
	if err := conn99.ReadJSON(&alertEv); err != nil {
		t.Fatalf("conn99 failed to receive alert after user 42 disconnect: %v", err)
	}
	if alertEv.Type != "alert" {
		t.Fatalf("expected alert event for user 99, got %+v", alertEv)
	}
}

func TestHub_SaveChartStateFanOut(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := ws.NewHub(logger)

	hub.SetChartStateHandlers(
		nil,
		func(ctx context.Context, userID int64, symbol, timeframe string, drawings, layout json.RawMessage) (any, error) {
			return map[string]any{
				"symbol":    symbol,
				"timeframe": timeframe,
				"drawings":  json.RawMessage(drawings),
				"layout":    json.RawMessage(layout),
			}, nil
		},
	)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go hub.Run(ctx)

	upgrader := websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		uid, err := strconv.ParseInt(r.URL.Query().Get("user_id"), 10, 64)
		if err != nil {
			http.Error(w, "bad user_id", http.StatusBadRequest)
			return
		}
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		client := ws.NewClient(hub, conn, uid, logger)
		hub.Register(client)
		go client.WritePump()
		go client.ReadPump()
	}))
	defer server.Close()

	wsURL := "ws" + strings.TrimPrefix(server.URL, "http")

	dial := func(uid string) *websocket.Conn {
		c, _, err := websocket.DefaultDialer.Dial(wsURL+"?user_id="+uid, nil)
		if err != nil {
			t.Fatalf("dial %s: %v", uid, err)
		}
		return c
	}

	conn42a := dial("42")
	defer conn42a.Close()
	conn42b := dial("42")
	defer conn42b.Close()
	conn99 := dial("99")
	defer conn99.Close()

	waitUntil(t, 2*time.Second, func() bool {
		return hub.UserClientCount(42) == 2 && hub.UserClientCount(99) == 1
	}, "all 3 clients registered")

	cmd := ws.ClientCommand{
		Action:    "save_chart_state",
		Symbol:    "btcusdt",
		Timeframe: "1h",
		Drawings:  json.RawMessage(`{"version":1,"drawings":[{"id":"d1"}]}`),
		Layout:    json.RawMessage(`{}`),
	}
	if err := conn42a.WriteJSON(cmd); err != nil {
		t.Fatalf("write save_chart_state: %v", err)
	}

	// Sender gets chart_state_saved, not an echoed chart_state.
	_ = conn42a.SetReadDeadline(time.Now().Add(2 * time.Second))
	var savedEv ws.ServerEvent
	if err := conn42a.ReadJSON(&savedEv); err != nil {
		t.Fatalf("conn42a read saved ack: %v", err)
	}
	if savedEv.Type != "chart_state_saved" || savedEv.Topic != "chart_state:BTCUSDT" {
		t.Fatalf("unexpected sender event: %+v", savedEv)
	}
	_ = conn42a.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	var echoEv ws.ServerEvent
	if err := conn42a.ReadJSON(&echoEv); err == nil {
		t.Fatalf("conn42a should not receive echoed chart_state, got: %+v", echoEv)
	}

	// Other session of the same user receives chart_state update.
	_ = conn42b.SetReadDeadline(time.Now().Add(2 * time.Second))
	var syncEv ws.ServerEvent
	if err := conn42b.ReadJSON(&syncEv); err != nil {
		t.Fatalf("conn42b read sync event: %v", err)
	}
	if syncEv.Type != "chart_state" || syncEv.Topic != "chart_state:BTCUSDT" || syncEv.Message != "chart state updated" {
		t.Fatalf("unexpected sync event for conn42b: %+v", syncEv)
	}

	// Different user must not receive the update.
	_ = conn99.SetReadDeadline(time.Now().Add(150 * time.Millisecond))
	var leakEv ws.ServerEvent
	if err := conn99.ReadJSON(&leakEv); err == nil {
		t.Fatalf("conn99 should not receive user 42 chart_state, got: %+v", leakEv)
	}
}
