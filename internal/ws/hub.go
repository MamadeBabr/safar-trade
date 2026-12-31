package ws

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
)

// ChartStateGetter loads a user's persisted chart state for the given symbol.
type ChartStateGetter func(ctx context.Context, userID int64, symbol string) (any, error)

// ChartStateSaver persists a user's chart state for the given symbol.
type ChartStateSaver func(ctx context.Context, userID int64, symbol, timeframe string, drawings, layout json.RawMessage) (any, error)

// AIChatHandler processes an AI chat request asynchronously over WebSocket.
type AIChatHandler func(ctx context.Context, userID int64, message, symbol, timeframe string) (any, error)

type topicAction struct {
	client    *Client
	topic     string
	subscribe bool
}

type broadcastMessage struct {
	topic string
	event ServerEvent
}

// Hub maintains the set of active clients, subscriptions to topics, and coordinates broadcasts.
type Hub struct {
	logger *slog.Logger

	mu          sync.RWMutex
	clients     map[*Client]bool
	topics      map[string]map[*Client]bool
	userClients map[int64]map[*Client]bool

	register     chan *Client
	unregister   chan *Client
	topicActions chan topicAction
	broadcast    chan broadcastMessage

	getChartState  ChartStateGetter
	saveChartState ChartStateSaver
	aiChatHandler  AIChatHandler
}

// SetAIChatHandler registers the callback used for WebSocket "ai_chat" requests.
func (h *Hub) SetAIChatHandler(fn AIChatHandler) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.aiChatHandler = fn
}

func (h *Hub) getAIChatHandler() AIChatHandler {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.aiChatHandler
}

// SetChartStateHandlers registers persistence callbacks for WebSocket chart state commands.
func (h *Hub) SetChartStateHandlers(getter ChartStateGetter, saver ChartStateSaver) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.getChartState = getter
	h.saveChartState = saver
}

func (h *Hub) chartStateHandlers() (ChartStateGetter, ChartStateSaver) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.getChartState, h.saveChartState
}

// NewHub creates a new WebSocket Hub.
func NewHub(logger *slog.Logger) *Hub {
	return &Hub{
		logger:       logger,
		clients:      make(map[*Client]bool),
		topics:       make(map[string]map[*Client]bool),
		userClients:  make(map[int64]map[*Client]bool),
		register:     make(chan *Client, 128),
		unregister:   make(chan *Client, 128),
		topicActions: make(chan topicAction, 512),
		broadcast:    make(chan broadcastMessage, 1024),
	}
}

// Run executes the central event routing loop until the context is canceled.
func (h *Hub) Run(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			if h.logger != nil {
				h.logger.Info("shutting down websocket hub")
			}
			h.closeAll()
			return

		case client := <-h.register:
			if client == nil || client.IsClosed() {
				continue
			}
			h.mu.Lock()
			h.clients[client] = true
			if client.userID > 0 {
				if h.userClients[client.userID] == nil {
					h.userClients[client.userID] = make(map[*Client]bool)
				}
				h.userClients[client.userID][client] = true
			}
			h.mu.Unlock()
			if h.logger != nil {
				h.logger.Debug("websocket client registered", slog.Int64("user_id", client.userID))
			}

		case client := <-h.unregister:
			if client == nil {
				continue
			}
			h.mu.Lock()
			if _, ok := h.clients[client]; ok {
				delete(h.clients, client)
				client.closeSend()

				// Remove from user index
				if client.userID > 0 && h.userClients[client.userID] != nil {
					delete(h.userClients[client.userID], client)
					if len(h.userClients[client.userID]) == 0 {
						delete(h.userClients, client.userID)
					}
				}

				// Remove from all topics
				for topic, clients := range h.topics {
					delete(clients, client)
					if len(clients) == 0 {
						delete(h.topics, topic)
					}
				}
			}
			h.mu.Unlock()
			if h.logger != nil {
				h.logger.Debug("websocket client unregistered", slog.Int64("user_id", client.userID))
			}

		case action := <-h.topicActions:
			h.mu.Lock()
			if action.subscribe {
				if !action.client.IsClosed() {
					if h.topics[action.topic] == nil {
						h.topics[action.topic] = make(map[*Client]bool)
					}
					h.topics[action.topic][action.client] = true
				}
			} else {
				if clients, ok := h.topics[action.topic]; ok {
					delete(clients, action.client)
					if len(clients) == 0 {
						delete(h.topics, action.topic)
					}
				}
			}
			h.mu.Unlock()

		case msg := <-h.broadcast:
			h.mu.RLock()
			// Find all clients subscribed to this exact topic
			if clients, ok := h.topics[msg.topic]; ok {
				for client := range clients {
					client.SendEvent(msg.event)
				}
			}
			h.mu.RUnlock()
		}
	}
}

// Register adds a newly connected client to the Hub.
func (h *Hub) Register(client *Client) {
	h.register <- client
}

// Unregister removes a disconnected client from the Hub.
func (h *Hub) Unregister(client *Client) {
	h.unregister <- client
}

// Subscribe attaches a client to a specific topic channel in FIFO order.
func (h *Hub) Subscribe(client *Client, topic string) {
	h.topicActions <- topicAction{client: client, topic: topic, subscribe: true}
}

// Unsubscribe detaches a client from a specific topic channel in FIFO order.
func (h *Hub) Unsubscribe(client *Client, topic string) {
	h.topicActions <- topicAction{client: client, topic: topic, subscribe: false}
}

// DisconnectUser notifies and closes all active WebSocket connections for the specified user.
func (h *Hub) DisconnectUser(userID int64, reason string) {
	if userID <= 0 {
		return
	}

	h.mu.Lock()
	userMap := h.userClients[userID]
	if len(userMap) == 0 {
		h.mu.Unlock()
		return
	}

	targets := make([]*Client, 0, len(userMap))
	for client := range userMap {
		targets = append(targets, client)
		delete(h.clients, client)
		for topic, topicClients := range h.topics {
			delete(topicClients, client)
			if len(topicClients) == 0 {
				delete(h.topics, topic)
			}
		}
	}
	delete(h.userClients, userID)
	h.mu.Unlock()

	for _, client := range targets {
		client.Disconnect(reason)
	}

	if h.logger != nil {
		h.logger.Info("disconnected user websocket connections",
			slog.Int64("user_id", userID),
			slog.Int("connections", len(targets)),
			slog.String("reason", reason),
		)
	}
}

// Broadcast sends an event to all clients subscribed to `topic`. Non-blocking.
func (h *Hub) Broadcast(topic string, data any) {
	event := NewServerEvent("message", topic, data, "")
	select {
	case h.broadcast <- broadcastMessage{topic: topic, event: event}:
	default:
		// Drop message if broadcast channel is congested
		if h.logger != nil {
			h.logger.Warn("hub broadcast channel full, dropping message", slog.String("topic", topic))
		}
	}
}

// BroadcastCandle sends a formatted candlestick tick to `candles:<symbol>:<timeframe>` subscribers.
func (h *Hub) BroadcastCandle(symbol, timeframe string, candle any) {
	topic := "candles:" + symbol + ":" + timeframe
	event := NewServerEvent("candle", topic, candle, "")
	select {
	case h.broadcast <- broadcastMessage{topic: topic, event: event}:
	default:
		if h.logger != nil {
			h.logger.Warn("hub candle broadcast dropped due to backpressure", slog.String("topic", topic))
		}
	}
}

// BroadcastAlert broadcasts a priority alert to all clients subscribed to the "alerts" topic.
func (h *Hub) BroadcastAlert(level, title, message string, metadata map[string]any) {
	topic := "alerts"
	alert := AlertPayload{
		Level:    level,
		Title:    title,
		Message:  message,
		Metadata: metadata,
	}
	event := NewServerEvent("alert", topic, alert, "")
	select {
	case h.broadcast <- broadcastMessage{topic: topic, event: event}:
	default:
		if h.logger != nil {
			h.logger.Warn("hub alert broadcast dropped due to backpressure", slog.String("title", title))
		}
	}
}

// SendToUser pushes a targeted message exclusively to all connections for a specific user.
func (h *Hub) SendToUser(userID int64, event ServerEvent) {
	h.SendToUserExcept(userID, nil, event)
}

// SendToUserExcept pushes a targeted message to all connections for a specific user
// except the optional `except` client (useful to avoid echoing a save back to its sender).
func (h *Hub) SendToUserExcept(userID int64, except *Client, event ServerEvent) {
	h.mu.RLock()
	defer h.mu.RUnlock()

	if clients, ok := h.userClients[userID]; ok {
		for client := range clients {
			if except != nil && client == except {
				continue
			}
			client.SendEvent(event)
		}
	}
}

// ClientCount returns the total number of connected clients.
func (h *Hub) ClientCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients)
}

// UserClientCount returns the number of active connections for a specific user.
func (h *Hub) UserClientCount(userID int64) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.userClients[userID])
}

// IsSubscribed reports whether the given client is currently subscribed to the topic.
func (h *Hub) IsSubscribed(client *Client, topic string) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if clients, ok := h.topics[topic]; ok {
		return clients[client]
	}
	return false
}

func (h *Hub) closeAll() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for client := range h.clients {
		client.closeSend()
		if client.conn != nil {
			_ = client.conn.Close()
		}
		client.markDone()
		delete(h.clients, client)
	}
	h.topics = make(map[string]map[*Client]bool)
	h.userClients = make(map[int64]map[*Client]bool)
}
