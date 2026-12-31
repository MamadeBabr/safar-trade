package ws

import (
	"context"
	"encoding/json"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const (
	writeWait      = 10 * time.Second
	pongWait       = 60 * time.Second
	pingPeriod     = (pongWait * 9) / 10
	maxMessageSize = 256 * 1024
	sendBufferSize = 256
)

// Client represents a single connected WebSocket client.
type Client struct {
	hub    *Hub
	conn   *websocket.Conn
	send   chan []byte
	userID int64
	logger *slog.Logger

	mu        sync.RWMutex
	topics    map[string]bool
	closed    bool
	pumping   atomic.Bool
	writeDone chan struct{}
	doneOnce  sync.Once
}

// NewClient constructs a new Client connection wrapper.
func NewClient(hub *Hub, conn *websocket.Conn, userID int64, logger *slog.Logger) *Client {
	return &Client{
		hub:       hub,
		conn:      conn,
		send:      make(chan []byte, sendBufferSize),
		userID:    userID,
		logger:    logger,
		topics:    make(map[string]bool),
		writeDone: make(chan struct{}),
	}
}

// Done returns a channel that is closed when the client connection is finished and closed.
func (c *Client) Done() <-chan struct{} {
	return c.writeDone
}

// IsClosed reports whether the client's send channel has been closed.
func (c *Client) IsClosed() bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.closed
}

// SubscribedTopics returns a copy of all topics currently subscribed to by this client.
func (c *Client) SubscribedTopics() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()

	topics := make([]string, 0, len(c.topics))
	for t := range c.topics {
		topics = append(topics, t)
	}
	return topics
}

// HasTopic returns true if the client is subscribed to the given topic.
func (c *Client) HasTopic(topic string) bool {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.topics[topic]
}

// addTopic tracks a topic subscription internally.
func (c *Client) addTopic(topic string) {
	c.mu.Lock()
	c.topics[topic] = true
	c.mu.Unlock()
}

// removeTopic removes a topic subscription internally.
func (c *Client) removeTopic(topic string) {
	c.mu.Lock()
	delete(c.topics, topic)
	c.mu.Unlock()
}

func (c *Client) closeSend() {
	c.mu.Lock()
	if !c.closed {
		c.closed = true
		close(c.send)
	}
	c.mu.Unlock()
}

func (c *Client) markDone() {
	c.doneOnce.Do(func() {
		close(c.writeDone)
	})
}

// Disconnect notifies the client with an error/status event and closes its connection.
func (c *Client) Disconnect(reason string) {
	if reason == "" {
		reason = "disconnected by server"
	}

	c.SendEvent(NewServerEvent("error", "", map[string]any{"reason": reason}, reason))
	c.closeSend()

	if c.conn != nil {
		// Allow WritePump to flush the disconnect event and close frame; fall back if WritePump is not running.
		go func() {
			select {
			case <-c.writeDone:
			case <-time.After(100 * time.Millisecond):
				if !c.pumping.Load() {
					_ = c.conn.Close()
					c.markDone()
				}
			}
		}()
	} else {
		c.markDone()
	}
}

// ReadPump handles incoming WebSocket frames from the client.
func (c *Client) ReadPump() {
	defer func() {
		c.hub.Unregister(c)
		if c.conn != nil {
			_ = c.conn.Close()
		}
	}()

	c.conn.SetReadLimit(maxMessageSize)
	_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
	c.conn.SetPongHandler(func(string) error {
		_ = c.conn.SetReadDeadline(time.Now().Add(pongWait))
		return nil
	})

	for {
		_, payload, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				if c.logger != nil {
					c.logger.Debug("websocket read error", slog.Any("error", err), slog.Int64("user_id", c.userID))
				}
			}
			break
		}

		var cmd ClientCommand
		if err := json.Unmarshal(payload, &cmd); err != nil {
			c.SendEvent(NewServerEvent("error", "", nil, "malformed JSON command"))
			continue
		}

		switch cmd.Action {
		case "subscribe":
			for _, topic := range cmd.Topics {
				if topic != "" {
					c.hub.Subscribe(c, topic)
					c.addTopic(topic)
				}
			}
			c.SendEvent(NewServerEvent("status", "", map[string]any{"subscribed": cmd.Topics}, "subscriptions updated"))

		case "unsubscribe":
			for _, topic := range cmd.Topics {
				if topic != "" {
					c.hub.Unsubscribe(c, topic)
					c.removeTopic(topic)
				}
			}
			c.SendEvent(NewServerEvent("status", "", map[string]any{"unsubscribed": cmd.Topics}, "unsubscribed successfully"))

		case "ping":
			c.SendEvent(NewServerEvent("pong", "", nil, "pong"))

		case "get_chart_state":
			getter, _ := c.hub.chartStateHandlers()
			if getter == nil {
				c.SendEvent(NewServerEvent("error", "", nil, "chart state storage unavailable"))
				continue
			}
			symbol := strings.TrimSpace(cmd.Symbol)
			if symbol == "" {
				c.SendEvent(NewServerEvent("error", "", nil, "symbol is required for get_chart_state"))
				continue
			}
			if symbol != "__layout__" {
				symbol = strings.ToUpper(symbol)
			}
			go func(sym string) {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				res, err := getter(ctx, c.userID, sym)
				if err != nil {
					if c.logger != nil {
						c.logger.Warn("ws get_chart_state failed", slog.Int64("user_id", c.userID), slog.String("symbol", sym), slog.Any("error", err))
					}
					c.SendEvent(NewServerEvent("error", "", map[string]any{"action": "get_chart_state", "symbol": sym}, "failed to load chart state"))
					return
				}
				c.SendEvent(NewServerEvent("chart_state", "chart_state:"+sym, res, ""))
			}(symbol)

		case "save_chart_state":
			_, saver := c.hub.chartStateHandlers()
			if saver == nil {
				c.SendEvent(NewServerEvent("error", "", nil, "chart state storage unavailable"))
				continue
			}
			symbol := strings.TrimSpace(cmd.Symbol)
			if symbol == "" {
				c.SendEvent(NewServerEvent("error", "", nil, "symbol is required for save_chart_state"))
				continue
			}
			if symbol != "__layout__" {
				symbol = strings.ToUpper(symbol)
			}
			tf := strings.TrimSpace(cmd.Timeframe)
			if tf == "" {
				tf = "15m"
			}
			drawings := append(json.RawMessage(nil), cmd.Drawings...)
			layout := append(json.RawMessage(nil), cmd.Layout...)
			go func(sym, timeframe string, dr, ly json.RawMessage) {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				saved, err := saver(ctx, c.userID, sym, timeframe, dr, ly)
				if err != nil {
					if c.logger != nil {
						c.logger.Warn("ws save_chart_state failed", slog.Int64("user_id", c.userID), slog.String("symbol", sym), slog.Any("error", err))
					}
					c.SendEvent(NewServerEvent("error", "", map[string]any{"action": "save_chart_state", "symbol": sym}, "failed to save chart state"))
					return
				}
				c.SendEvent(NewServerEvent("chart_state_saved", "chart_state:"+sym, saved, "chart state saved"))
				// Fan out the updated state to all other active tabs/devices for this user
				c.hub.SendToUserExcept(c.userID, c, NewServerEvent("chart_state", "chart_state:"+sym, saved, "chart state updated"))
			}(symbol, tf, drawings, layout)

		case "ai_chat":
			aiHandler := c.hub.getAIChatHandler()
			if aiHandler == nil {
				c.SendEvent(NewServerEvent("ai_error", "ai_chat", nil, "AI chat is not configured on the server"))
				continue
			}
			msgText := strings.TrimSpace(cmd.Message)
			if msgText == "" {
				c.SendEvent(NewServerEvent("ai_error", "ai_chat", nil, "message is required"))
				continue
			}
			sym := strings.ToUpper(strings.TrimSpace(cmd.Symbol))
			if sym == "" {
				sym = "BTCUSDT"
			}
			tf := strings.TrimSpace(cmd.Timeframe)
			if tf == "" {
				tf = "15m"
			}
			c.SendEvent(NewServerEvent("ai_status", "ai_chat", map[string]any{"status": "thinking"}, "Analyzing chart..."))
			go func(prompt, symbol, timeframe string) {
				ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
				defer cancel()
				res, err := aiHandler(ctx, c.userID, prompt, symbol, timeframe)
				if err != nil {
					if c.logger != nil {
						c.logger.Warn("ws ai_chat failed", slog.Int64("user_id", c.userID), slog.Any("error", err))
					}
					c.SendEvent(NewServerEvent("ai_error", "ai_chat", nil, err.Error()))
					return
				}
				c.SendEvent(NewServerEvent("ai_response", "ai_chat", res, ""))
			}(msgText, sym, tf)

		default:
			c.SendEvent(NewServerEvent("error", "", nil, "unknown action: "+cmd.Action))
		}
	}
}

// WritePump pushes queued messages to the WebSocket client and handles heartbeat pings.
func (c *Client) WritePump() {
	c.pumping.Store(true)
	ticker := time.NewTicker(pingPeriod)
	defer func() {
		ticker.Stop()
		if c.conn != nil {
			_ = c.conn.Close()
		}
		c.markDone()
	}()

	for {
		select {
		case message, ok := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if !ok {
				// The hub closed the channel
				_ = c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}

			w, err := c.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				return
			}
			_, _ = w.Write(message)

			// Drain and batch any additional buffered messages to optimize throughput
			n := len(c.send)
			for i := 0; i < n; i++ {
				_, _ = w.Write([]byte{'\n'})
				_, _ = w.Write(<-c.send)
			}

			if err := w.Close(); err != nil {
				return
			}

		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(writeWait))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

// SendEvent serializes and enqueues a ServerEvent. Non-blocking: drops if buffer is full.
func (c *Client) SendEvent(event ServerEvent) {
	data, err := json.Marshal(event)
	if err != nil {
		return
	}

	c.mu.RLock()
	defer c.mu.RUnlock()
	if c.closed {
		return
	}

	select {
	case c.send <- data:
	default:
		// Send buffer full - slow consumer, drop message to prevent blocking the hub
		if c.logger != nil {
			c.logger.Warn("dropping websocket message for slow consumer",
				slog.Int64("user_id", c.userID),
				slog.String("type", event.Type),
			)
		}
	}
}
