package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/repository"
)

// PriceAlertNotifier is called whenever a price alert triggers (e.g. WebSocket push to the owner).
type PriceAlertNotifier func(alert *model.PriceAlert, currentPrice float64)

// PriceAlertService manages active price alerts in memory and evaluates live ticks for crossings.
type PriceAlertService struct {
	repo       repository.PriceAlertRepository
	logger     *slog.Logger
	webhookURL string
	notifier   PriceAlertNotifier
	httpClient *http.Client

	mu        sync.Mutex
	active    map[string][]model.PriceAlert // symbol -> active alerts
	lastPrice map[string]float64            // symbol -> previous price
}

// NewPriceAlertService constructs a PriceAlertService with optional webhook URL.
func NewPriceAlertService(repo repository.PriceAlertRepository, logger *slog.Logger, webhookURL string) *PriceAlertService {
	return &PriceAlertService{
		repo:       repo,
		logger:     logger,
		webhookURL: strings.TrimSpace(webhookURL),
		httpClient: &http.Client{Timeout: 5 * time.Second},
		active:     make(map[string][]model.PriceAlert),
		lastPrice:  make(map[string]float64),
	}
}

// SetNotifier sets the callback invoked when an alert fires (e.g. push to user's WebSocket).
func (s *PriceAlertService) SetNotifier(fn PriceAlertNotifier) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.notifier = fn
}

// LoadActive loads all active alerts from PostgreSQL into the in-memory index.
func (s *PriceAlertService) LoadActive(ctx context.Context) error {
	alerts, err := s.repo.ListActive(ctx)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active = make(map[string][]model.PriceAlert)
	for _, a := range alerts {
		sym := strings.ToUpper(strings.TrimSpace(a.Symbol))
		s.active[sym] = append(s.active[sym], a)
	}
	if s.logger != nil {
		s.logger.Info("loaded active price alerts into memory", slog.Int("count", len(alerts)))
	}
	return nil
}

// Create persists a new price alert and registers it in the live evaluator.
func (s *PriceAlertService) Create(ctx context.Context, userID int64, req model.CreatePriceAlertRequest) (*model.PriceAlert, error) {
	sym := strings.ToUpper(strings.TrimSpace(req.Symbol))
	cond := strings.ToLower(strings.TrimSpace(req.Condition))
	if cond == "" {
		cond = "cross"
	}
	if cond != "cross" && cond != "above" && cond != "below" {
		return nil, fmt.Errorf("invalid condition %q: must be cross, above, or below", req.Condition)
	}

	created, err := s.repo.Create(ctx, &model.PriceAlert{
		UserID:      userID,
		Symbol:      sym,
		Condition:   cond,
		TargetPrice: req.TargetPrice,
		Note:        strings.TrimSpace(req.Note),
	})
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	s.active[sym] = append(s.active[sym], *created)
	s.mu.Unlock()

	return created, nil
}

// ListByUser returns all price alerts for the given user.
func (s *PriceAlertService) ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error) {
	return s.repo.ListByUser(ctx, userID)
}

// Delete removes a price alert from PostgreSQL and memory.
func (s *PriceAlertService) Delete(ctx context.Context, userID, id int64) error {
	if err := s.repo.Delete(ctx, userID, id); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for sym, list := range s.active {
		filtered := list[:0]
		for _, a := range list {
			if a.ID != id {
				filtered = append(filtered, a)
			}
		}
		if len(filtered) == 0 {
			delete(s.active, sym)
		} else {
			s.active[sym] = filtered
		}
	}
	return nil
}

func isCrossed(condition string, prev, curr, target float64) bool {
	if prev <= 0 || curr <= 0 || target <= 0 {
		return false
	}
	crossedUp := prev < target && curr >= target
	crossedDown := prev > target && curr <= target
	switch condition {
	case "above":
		return crossedUp
	case "below":
		return crossedDown
	default: // "cross"
		return crossedUp || crossedDown
	}
}

// CheckPrice evaluates all active alerts for the given symbol against the incoming price tick.
func (s *PriceAlertService) CheckPrice(symbol string, price float64) {
	if symbol == "" || price <= 0 {
		return
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))

	s.mu.Lock()
	prev := s.lastPrice[sym]
	s.lastPrice[sym] = price

	list := s.active[sym]
	if len(list) == 0 || prev <= 0 {
		s.mu.Unlock()
		return
	}

	var triggered []model.PriceAlert
	remaining := make([]model.PriceAlert, 0, len(list))
	for _, a := range list {
		if isCrossed(a.Condition, prev, price, a.TargetPrice) {
			triggered = append(triggered, a)
		} else {
			remaining = append(remaining, a)
		}
	}
	if len(remaining) == 0 {
		delete(s.active, sym)
	} else {
		s.active[sym] = remaining
	}
	notifier := s.notifier
	webhookURL := s.webhookURL
	s.mu.Unlock()

	for _, alert := range triggered {
		go s.handleTriggered(alert, price, notifier, webhookURL)
	}
}

func (s *PriceAlertService) handleTriggered(alert model.PriceAlert, price float64, notifier PriceAlertNotifier, webhookURL string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	updated, err := s.repo.MarkTriggered(ctx, alert.ID, price)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("failed to mark price alert triggered", slog.Int64("alert_id", alert.ID), slog.Any("error", err))
		}
		updated = &alert
		updated.IsActive = false
		updated.TriggeredPrice = &price
	}

	if notifier != nil {
		notifier(updated, price)
	}

	if webhookURL != "" {
		s.sendWebhook(ctx, webhookURL, updated, price)
	}
}

func (s *PriceAlertService) sendWebhook(ctx context.Context, webhookURL string, alert *model.PriceAlert, price float64) {
	payload := map[string]any{
		"event":           "price_alert_triggered",
		"alert_id":        alert.ID,
		"user_id":         alert.UserID,
		"symbol":          alert.Symbol,
		"condition":       alert.Condition,
		"target_price":    alert.TargetPrice,
		"triggered_price": price,
		"note":            alert.Note,
		"timestamp":       time.Now().UTC().Format(time.RFC3339),
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, webhookURL, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.httpClient.Do(req)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("price alert webhook failed", slog.Int64("alert_id", alert.ID), slog.Any("error", err))
		}
		return
	}
	_ = resp.Body.Close()
}
