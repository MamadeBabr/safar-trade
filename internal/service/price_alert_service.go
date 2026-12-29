package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/hossen/safar-trade/internal/analysis"
	"github.com/hossen/safar-trade/internal/chartclient"
	"github.com/hossen/safar-trade/internal/model"
	tfCandle "github.com/hossen/safar-trade/internal/processing/candle"
	"github.com/hossen/safar-trade/internal/repository"
)

const (
	maxConditionsPerAlert   = 5
	maxChartIndicators      = 6
	maxIndicatorPeriod      = 500
	defaultBufferBars       = 200
	maxBufferBars           = 1000
	defaultChartTimeframe   = "15m"
	defaultChartTheme       = "vela-dark"
	defaultChartLastN       = 180
	minChartLastN           = 30
	maxChartLastN           = 500
)

var allowedChartThemes = map[string]bool{
	"vela-dark":         true,
	"tradingview-dark":  true,
	"tradingview-light": true,
}

var allowedConditionOps = map[string]bool{
	">":           true,
	">=":          true,
	"<":           true,
	"<=":          true,
	"cross":       true,
	"cross_above": true,
	"cross_below": true,
}

// AlertTriggerEvent contains the fired alert, evaluated values, and optional rendered PNG chart.
type AlertTriggerEvent struct {
	Alert           *model.PriceAlert
	TriggeredPrice  float64
	TriggeredValues map[string]float64
	ChartPNG        []byte
}

// PriceAlertNotifier is called whenever a price or indicator alert triggers.
type PriceAlertNotifier func(event AlertTriggerEvent)

type tfKey struct {
	symbol    string
	timeframe string
}

type compoundAlertState struct {
	alert     model.PriceAlert
	hasPrev   bool
	prevMatch bool
	prevLeft  []float64
	prevRight []float64
}

type triggeredDispatch struct {
	alert           model.PriceAlert
	price           float64
	triggeredValues map[string]float64
	chartBars       []analysis.Bar
}

// PriceAlertService manages active price and compound indicator alerts in memory,
// evaluates live ticks / timeframe candle updates, and optionally renders chart PNGs via svg-lib.
type PriceAlertService struct {
	repo        repository.PriceAlertRepository
	candleRepo  tfCandle.Repository
	chartClient *chartclient.Client
	logger      *slog.Logger
	webhookURL  string
	notifier    PriceAlertNotifier
	httpClient  *http.Client

	mu        sync.Mutex
	active    map[string][]model.PriceAlert   // symbol -> legacy simple price alerts
	lastPrice map[string]float64              // symbol -> previous price
	compound  map[tfKey][]compoundAlertState  // (symbol, tf) -> compound indicator alerts
	buffers   map[tfKey][]analysis.Bar        // (symbol, tf) -> warmed bar history
	bufCaps   map[tfKey]int                   // (symbol, tf) -> required bar capacity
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
		compound:   make(map[tfKey][]compoundAlertState),
		buffers:    make(map[tfKey][]analysis.Bar),
		bufCaps:    make(map[tfKey]int),
	}
}

// SetNotifier sets the callback invoked when an alert fires (e.g. WebSocket push & Telegram).
func (s *PriceAlertService) SetNotifier(fn PriceAlertNotifier) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.notifier = fn
}

// SetCandleRepo attaches the candle repository used for buffer warmup and on-trigger chart candles.
func (s *PriceAlertService) SetCandleRepo(repo tfCandle.Repository) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.candleRepo = repo
}

// SetChartClient attaches the svg-lib client used when chart_config.enabled is true.
func (s *PriceAlertService) SetChartClient(client *chartclient.Client) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.chartClient = client
}

// LoadActive loads all active alerts from PostgreSQL into memory and warms candle buffers for compound alerts.
func (s *PriceAlertService) LoadActive(ctx context.Context) error {
	alerts, err := s.repo.ListActive(ctx)
	if err != nil {
		return err
	}

	active := make(map[string][]model.PriceAlert)
	compound := make(map[tfKey][]compoundAlertState)
	caps := make(map[tfKey]int)

	for _, a := range alerts {
		sym := strings.ToUpper(strings.TrimSpace(a.Symbol))
		a.Symbol = sym
		if a.IsCompound() && a.Timeframe != nil && *a.Timeframe != "" {
			key := tfKey{symbol: sym, timeframe: *a.Timeframe}
			compound[key] = append(compound[key], compoundAlertState{alert: a})
			needed := requiredBarsForAlert(&a)
			if needed > caps[key] {
				caps[key] = needed
			}
		} else {
			active[sym] = append(active[sym], a)
		}
	}

	s.mu.Lock()
	candleRepo := s.candleRepo
	s.mu.Unlock()

	warmed := make(map[tfKey][]analysis.Bar, len(caps))
	if candleRepo != nil {
		for key, needed := range caps {
			bars, fetchErr := fetchBars(ctx, candleRepo, tfCandle.Timeframe(key.timeframe), key.symbol, needed)
			if fetchErr != nil {
				if s.logger != nil {
					s.logger.Warn("failed to warm indicator alert buffer",
						slog.String("symbol", key.symbol),
						slog.String("timeframe", key.timeframe),
						slog.Any("error", fetchErr),
					)
				}
				continue
			}
			warmed[key] = bars
		}
	}

	s.mu.Lock()
	s.active = active
	s.compound = compound
	s.buffers = warmed
	s.bufCaps = caps
	s.mu.Unlock()

	if s.logger != nil {
		s.logger.Info("loaded active price & indicator alerts into memory",
			slog.Int("total", len(alerts)),
			slog.Int("compound_keys", len(compound)),
		)
	}
	return nil
}

// Create validates, persists, warms up (if needed), and registers a new alert.
func (s *PriceAlertService) Create(ctx context.Context, userID int64, req model.CreatePriceAlertRequest) (*model.PriceAlert, error) {
	alert, err := normalizeAndValidateCreate(userID, req)
	if err != nil {
		return nil, err
	}

	var warmedBars []analysis.Bar
	var key tfKey
	var needed int
	if alert.IsCompound() {
		key = tfKey{symbol: alert.Symbol, timeframe: *alert.Timeframe}
		needed = requiredBarsForAlert(alert)
		s.mu.Lock()
		candleRepo := s.candleRepo
		curLen := len(s.buffers[key])
		curCap := s.bufCaps[key]
		s.mu.Unlock()

		if candleRepo != nil && (curLen == 0 || needed > curCap) {
			bars, fetchErr := fetchBars(ctx, candleRepo, tfCandle.Timeframe(key.timeframe), key.symbol, needed)
			if fetchErr != nil {
				if s.logger != nil {
					s.logger.Warn("failed to warm buffer for new indicator alert",
						slog.String("symbol", key.symbol),
						slog.String("timeframe", key.timeframe),
						slog.Any("error", fetchErr),
					)
				}
			} else {
				warmedBars = bars
			}
		}
	}

	created, err := s.repo.Create(ctx, alert)
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	if created.IsCompound() && created.Timeframe != nil && *created.Timeframe != "" {
		s.compound[key] = append(s.compound[key], compoundAlertState{alert: *created})
		if needed > s.bufCaps[key] {
			s.bufCaps[key] = needed
		}
		if len(warmedBars) > 0 {
			s.buffers[key] = mergeBars(s.buffers[key], warmedBars, s.bufCaps[key])
		}
	} else {
		s.active[created.Symbol] = append(s.active[created.Symbol], *created)
	}
	s.mu.Unlock()

	return created, nil
}

// ListByUser returns all alerts for the given user.
func (s *PriceAlertService) ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error) {
	return s.repo.ListByUser(ctx, userID)
}

// Delete removes an alert from PostgreSQL and memory, cleaning up unused candle buffers.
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

	for key, list := range s.compound {
		filtered := make([]compoundAlertState, 0, len(list))
		for _, st := range list {
			if st.alert.ID != id {
				filtered = append(filtered, st)
			}
		}
		if len(filtered) == 0 {
			delete(s.compound, key)
			delete(s.buffers, key)
			delete(s.bufCaps, key)
		} else {
			s.compound[key] = filtered
			s.recomputeCapLocked(key)
		}
	}
	return nil
}

func (s *PriceAlertService) recomputeCapLocked(key tfKey) {
	maxCap := 0
	for _, st := range s.compound[key] {
		if need := requiredBarsForAlert(&st.alert); need > maxCap {
			maxCap = need
		}
	}
	if maxCap > 0 {
		s.bufCaps[key] = maxCap
	}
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

// CheckPrice evaluates legacy simple price alerts for the given symbol against the incoming price tick.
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

	var dispatched []triggeredDispatch
	remaining := make([]model.PriceAlert, 0, len(list))
	for _, a := range list {
		if isCrossed(a.Condition, prev, price, a.TargetPrice) {
			dispatched = append(dispatched, triggeredDispatch{
				alert: a,
				price: price,
			})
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

	for _, d := range dispatched {
		go s.handleTriggered(d, notifier, webhookURL)
	}
}

// CheckCandle updates the in-memory bar buffer for active compound alerts on (symbol, tf)
// and evaluates alerts whose eval_on matches ("tick" on live updates, "close" on bucket rollover).
func (s *PriceAlertService) CheckCandle(tf tfCandle.Timeframe, c *tfCandle.TimeframeCandle) {
	if c == nil || c.Symbol == "" {
		return
	}
	sym := strings.ToUpper(strings.TrimSpace(c.Symbol))
	key := tfKey{symbol: sym, timeframe: string(tf)}

	s.mu.Lock()
	states := s.compound[key]
	if len(states) == 0 {
		s.mu.Unlock()
		return
	}

	bar, ok := parseTFCandleToBar(*c)
	if !ok {
		s.mu.Unlock()
		return
	}

	buf := s.buffers[key]
	if len(buf) == 0 {
		// Seed with the live bar; full history warmup happens on LoadActive/Create.
		s.buffers[key] = []analysis.Bar{bar}
		s.mu.Unlock()
		return
	}

	lastIdx := len(buf) - 1
	lastTime := buf[lastIdx].Time
	var dispatched []triggeredDispatch

	switch {
	case bar.Time == lastTime:
		buf[lastIdx] = bar
		s.buffers[key] = buf
		dispatched = s.evalStatesLocked(key, buf, "tick")
	case bar.Time > lastTime:
		// Previous bar just closed: evaluate "close" alerts against the finalized series first.
		dispatched = append(dispatched, s.evalStatesLocked(key, buf, "close")...)
		// Append new bar and trim buffer to required capacity.
		if len(s.compound[key]) > 0 {
			capBars := s.bufCaps[key]
			if capBars < defaultBufferBars {
				capBars = defaultBufferBars
			}
			buf = append(buf, bar)
			if len(buf) > capBars {
				buf = append([]analysis.Bar(nil), buf[len(buf)-capBars:]...)
			}
			s.buffers[key] = buf
			dispatched = append(dispatched, s.evalStatesLocked(key, buf, "tick")...)
		}
	default:
		// Stale out-of-order candle update; ignore.
		s.mu.Unlock()
		return
	}

	notifier := s.notifier
	webhookURL := s.webhookURL
	s.mu.Unlock()

	for _, d := range dispatched {
		go s.handleTriggered(d, notifier, webhookURL)
	}
}

func (s *PriceAlertService) evalStatesLocked(key tfKey, bars []analysis.Bar, evalMode string) []triggeredDispatch {
	states := s.compound[key]
	if len(states) == 0 || len(bars) == 0 {
		return nil
	}

	latestPrice := bars[len(bars)-1].Close
	var dispatched []triggeredDispatch
	remaining := make([]compoundAlertState, 0, len(states))

	for _, st := range states {
		mode := st.alert.EvalOn
		if mode == "" {
			mode = "close"
		}
		if mode != evalMode {
			remaining = append(remaining, st)
			continue
		}

		triggered, nextState, values, ready := evaluateCompoundAlert(st, bars)
		if !ready {
			remaining = append(remaining, st)
			continue
		}
		if triggered {
			var chartBars []analysis.Bar
			if st.alert.ChartConfig != nil && st.alert.ChartConfig.Enabled {
				chartTF := st.alert.ChartConfig.Timeframe
				if chartTF == "" {
					chartTF = key.timeframe
				}
				if chartTF == key.timeframe && len(bars) >= chartclient.RequiredBars(st.alert.ChartConfig) {
					chartBars = make([]analysis.Bar, len(bars))
					copy(chartBars, bars)
				}
			}
			dispatched = append(dispatched, triggeredDispatch{
				alert:           st.alert,
				price:           latestPrice,
				triggeredValues: values,
				chartBars:       chartBars,
			})
		} else {
			remaining = append(remaining, nextState)
		}
	}

	if len(remaining) == 0 {
		delete(s.compound, key)
		delete(s.buffers, key)
		delete(s.bufCaps, key)
	} else {
		s.compound[key] = remaining
		if len(dispatched) > 0 {
			s.recomputeCapLocked(key)
		}
	}
	return dispatched
}

func (s *PriceAlertService) handleTriggered(d triggeredDispatch, notifier PriceAlertNotifier, webhookURL string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	updated, err := s.repo.MarkTriggered(ctx, d.alert.ID, d.price, d.triggeredValues)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("failed to mark price alert triggered", slog.Int64("alert_id", d.alert.ID), slog.Any("error", err))
		}
		updated = &d.alert
		updated.IsActive = false
		updated.TriggeredPrice = &d.price
		updated.TriggeredValues = d.triggeredValues
	}

	var chartPNG []byte
	if updated.ChartConfig != nil && updated.ChartConfig.Enabled {
		s.mu.Lock()
		chartClient := s.chartClient
		candleRepo := s.candleRepo
		s.mu.Unlock()

		if chartClient != nil && chartClient.Enabled() {
			chartTF := updated.ChartConfig.Timeframe
			if chartTF == "" && updated.Timeframe != nil {
				chartTF = *updated.Timeframe
			}
			if chartTF == "" {
				chartTF = defaultChartTimeframe
			}

			bars := d.chartBars
			if len(bars) == 0 && candleRepo != nil {
				needed := chartclient.RequiredBars(updated.ChartConfig)
				fetched, fetchErr := fetchBars(ctx, candleRepo, tfCandle.Timeframe(chartTF), updated.Symbol, needed)
				if fetchErr != nil {
					if s.logger != nil {
						s.logger.Warn("failed to fetch candles for alert chart snapshot",
							slog.Int64("alert_id", updated.ID),
							slog.String("symbol", updated.Symbol),
							slog.String("timeframe", chartTF),
							slog.Any("error", fetchErr),
						)
					}
				} else {
					bars = fetched
				}
			}

			if len(bars) > 0 {
				pngBytes, renderErr := chartClient.RenderPNG(ctx, updated.Symbol, chartTF, bars, updated.ChartConfig)
				if renderErr != nil {
					if s.logger != nil {
						s.logger.Warn("failed to render alert chart PNG via svg-lib",
							slog.Int64("alert_id", updated.ID),
							slog.Any("error", renderErr),
						)
					}
				} else {
					chartPNG = pngBytes
				}
			}
		}
	}

	if notifier != nil {
		notifier(AlertTriggerEvent{
			Alert:           updated,
			TriggeredPrice:  d.price,
			TriggeredValues: d.triggeredValues,
			ChartPNG:        chartPNG,
		})
	}

	if webhookURL != "" {
		s.sendWebhook(ctx, webhookURL, updated, d.price, d.triggeredValues, len(chartPNG) > 0)
	}
}

func (s *PriceAlertService) sendWebhook(ctx context.Context, webhookURL string, alert *model.PriceAlert, price float64, triggeredValues map[string]float64, hasChart bool) {
	payload := map[string]any{
		"event":            "price_alert_triggered",
		"alert_id":         alert.ID,
		"user_id":          alert.UserID,
		"symbol":           alert.Symbol,
		"condition":        alert.Condition,
		"summary":          alert.Summary(),
		"target_price":     alert.TargetPrice,
		"triggered_price":  price,
		"triggered_values": triggeredValues,
		"timeframe":        alert.Timeframe,
		"has_chart":        hasChart,
		"note":             alert.Note,
		"timestamp":        time.Now().UTC().Format(time.RFC3339),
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

// --- Pure evaluation & validation helpers ---

func evaluateCompoundAlert(st compoundAlertState, bars []analysis.Bar) (triggered bool, next compoundAlertState, values map[string]float64, ready bool) {
	conds := st.alert.Conditions
	if len(conds) == 0 || len(bars) == 0 {
		return false, st, nil, false
	}

	closes := make([]float64, len(bars))
	for i, b := range bars {
		closes[i] = b.Close
	}

	currLeft := make([]float64, len(conds))
	currRight := make([]float64, len(conds))
	values = make(map[string]float64, len(conds)*2+1)
	values["price"] = bars[len(bars)-1].Close

	matchAll := !strings.EqualFold(st.alert.MatchMode, "any")
	allMatched := true
	anyMatched := false
	hasCrossOp := false

	for i, c := range conds {
		lv, lok := computeOperandValue(c.Left, bars, closes)
		rv, rok := computeOperandValue(c.Right, bars, closes)
		if !lok || !rok {
			return false, st, nil, false
		}
		currLeft[i] = lv
		currRight[i] = rv
		if c.Left.Type != "number" {
			values[c.Left.Label()] = lv
		}
		if c.Right.Type != "number" {
			values[c.Right.Label()] = rv
		}

		var prevL, prevR float64
		hasPrevPair := st.hasPrev && i < len(st.prevLeft) && i < len(st.prevRight)
		if hasPrevPair {
			prevL = st.prevLeft[i]
			prevR = st.prevRight[i]
		}

		matched := false
		switch c.Op {
		case ">":
			matched = lv > rv
		case ">=":
			matched = lv >= rv
		case "<":
			matched = lv < rv
		case "<=":
			matched = lv <= rv
		case "cross_above":
			hasCrossOp = true
			matched = hasPrevPair && prevL < prevR && lv >= rv
		case "cross_below":
			hasCrossOp = true
			matched = hasPrevPair && prevL > prevR && lv <= rv
		case "cross":
			hasCrossOp = true
			matched = hasPrevPair && ((prevL < prevR && lv >= rv) || (prevL > prevR && lv <= rv))
		}

		if matched {
			anyMatched = true
		} else {
			allMatched = false
		}
	}

	currMatch := allMatched
	if !matchAll {
		currMatch = anyMatched
	}

	next = compoundAlertState{
		alert:     st.alert,
		hasPrev:   true,
		prevMatch: currMatch,
		prevLeft:  currLeft,
		prevRight: currRight,
	}

	if !st.hasPrev {
		// First observation seeds baseline so already-true conditions don't fire immediately.
		return false, next, values, true
	}

	if hasCrossOp {
		return currMatch, next, values, true
	}
	// Level/compound condition: fire on rising edge (false -> true).
	return !st.prevMatch && currMatch, next, values, true
}

func computeOperandValue(op model.AlertOperand, bars []analysis.Bar, closes []float64) (float64, bool) {
	switch op.Type {
	case "number":
		if op.Value == nil || math.IsNaN(*op.Value) || math.IsInf(*op.Value, 0) {
			return 0, false
		}
		return *op.Value, true
	case "price":
		v := bars[len(bars)-1].Close
		return v, isFinite(v)
	case "sma":
		return lastFiniteValue(analysis.SMA(closes, op.Period))
	case "ema":
		return lastFiniteValue(analysis.EMA(closes, op.Period))
	case "rsi":
		return lastFiniteValue(analysis.RSI(closes, op.Period))
	case "atr":
		return lastFiniteValue(analysis.ATR(bars, op.Period))
	case "vwap":
		return lastFiniteValue(analysis.VWAP(bars))
	case "obv":
		return lastFiniteValue(analysis.OBV(bars))
	case "macd":
		m, sig, h := analysis.MACD(closes, op.Fast, op.Slow, op.Signal)
		switch op.Field {
		case "signal":
			return lastFiniteValue(sig)
		case "histogram":
			return lastFiniteValue(h)
		default:
			return lastFiniteValue(m)
		}
	case "bb":
		u, mid, l := analysis.BollingerBands(closes, op.Period, op.StdDev)
		switch op.Field {
		case "upper":
			return lastFiniteValue(u)
		case "lower":
			return lastFiniteValue(l)
		default:
			return lastFiniteValue(mid)
		}
	default:
		return 0, false
	}
}

func lastFiniteValue(series []float64) (float64, bool) {
	if len(series) == 0 {
		return 0, false
	}
	v := series[len(series)-1]
	return v, isFinite(v)
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func normalizeAndValidateCreate(userID int64, req model.CreatePriceAlertRequest) (*model.PriceAlert, error) {
	sym := strings.ToUpper(strings.TrimSpace(req.Symbol))
	if len(sym) < 2 || len(sym) > 32 {
		return nil, fmt.Errorf("symbol must be between 2 and 32 characters")
	}

	note := strings.TrimSpace(req.Note)
	if len(note) > 255 {
		return nil, fmt.Errorf("note must be at most 255 characters")
	}

	// Legacy simple price alert path.
	if len(req.Conditions) == 0 {
		cond := strings.ToLower(strings.TrimSpace(req.Condition))
		if cond == "" {
			cond = "cross"
		}
		if cond != "cross" && cond != "above" && cond != "below" {
			return nil, fmt.Errorf("invalid condition %q: must be cross, above, or below", req.Condition)
		}
		if req.TargetPrice <= 0 {
			return nil, fmt.Errorf("target_price must be > 0 (or provide conditions for an indicator alert)")
		}

		chartCfg, err := normalizeChartConfig(req.ChartConfig, "")
		if err != nil {
			return nil, err
		}

		return &model.PriceAlert{
			UserID:      userID,
			Symbol:      sym,
			Condition:   cond,
			TargetPrice: req.TargetPrice,
			MatchMode:   "all",
			EvalOn:      "tick",
			ChartConfig: chartCfg,
			Note:        note,
		}, nil
	}

	// Compound indicator alert path.
	if len(req.Conditions) > maxConditionsPerAlert {
		return nil, fmt.Errorf("too many conditions: max %d allowed", maxConditionsPerAlert)
	}

	tfRaw := strings.TrimSpace(req.Timeframe)
	if tfRaw == "" {
		return nil, fmt.Errorf("timeframe is required when conditions are specified")
	}
	tf, ok := tfCandle.ParseTimeframe(tfRaw)
	if !ok {
		return nil, fmt.Errorf("invalid timeframe %q: supported are 1m, 5m, 15m, 30m, 60m (1h), 240m (4h), 1d, 1w, 1M", tfRaw)
	}
	tfStr := string(tf)

	matchMode := strings.ToLower(strings.TrimSpace(req.MatchMode))
	if matchMode == "" {
		matchMode = "all"
	}
	if matchMode != "all" && matchMode != "any" {
		return nil, fmt.Errorf("invalid match_mode %q: must be all or any", req.MatchMode)
	}

	evalOn := strings.ToLower(strings.TrimSpace(req.EvalOn))
	if evalOn == "" {
		evalOn = "close"
	}
	if evalOn != "close" && evalOn != "tick" {
		return nil, fmt.Errorf("invalid eval_on %q: must be close or tick", req.EvalOn)
	}

	normConds := make([]model.AlertCondition, len(req.Conditions))
	for i, c := range req.Conditions {
		left, err := normalizeOperand(c.Left)
		if err != nil {
			return nil, fmt.Errorf("conditions[%d].left: %w", i, err)
		}
		right, err := normalizeOperand(c.Right)
		if err != nil {
			return nil, fmt.Errorf("conditions[%d].right: %w", i, err)
		}
		op := strings.ToLower(strings.TrimSpace(c.Op))
		if !allowedConditionOps[op] {
			return nil, fmt.Errorf("conditions[%d].op %q is invalid: allowed are >, >=, <, <=, cross, cross_above, cross_below", i, c.Op)
		}
		normConds[i] = model.AlertCondition{
			Left:  left,
			Op:    op,
			Right: right,
		}
	}

	chartCfg, err := normalizeChartConfig(req.ChartConfig, tfStr)
	if err != nil {
		return nil, err
	}

	return &model.PriceAlert{
		UserID:      userID,
		Symbol:      sym,
		Condition:   "compound",
		TargetPrice: 0,
		Timeframe:   &tfStr,
		MatchMode:   matchMode,
		EvalOn:      evalOn,
		Conditions:  normConds,
		ChartConfig: chartCfg,
		Note:        note,
	}, nil
}

func normalizeOperand(op model.AlertOperand) (model.AlertOperand, error) {
	t := strings.ToLower(strings.TrimSpace(op.Type))
	op.Type = t
	op.Field = strings.ToLower(strings.TrimSpace(op.Field))

	switch t {
	case "number":
		if op.Value == nil || !isFinite(*op.Value) {
			return op, fmt.Errorf("numeric operand requires a finite value")
		}
		return model.AlertOperand{Type: "number", Value: op.Value}, nil
	case "price", "vwap", "obv":
		return model.AlertOperand{Type: t}, nil
	case "sma", "ema":
		if op.Period == 0 {
			op.Period = 20
		}
		if op.Period < 1 || op.Period > maxIndicatorPeriod {
			return op, fmt.Errorf("period must be between 1 and %d", maxIndicatorPeriod)
		}
		return model.AlertOperand{Type: t, Period: op.Period}, nil
	case "rsi", "atr":
		if op.Period == 0 {
			op.Period = 14
		}
		if op.Period < 1 || op.Period > maxIndicatorPeriod {
			return op, fmt.Errorf("period must be between 1 and %d", maxIndicatorPeriod)
		}
		return model.AlertOperand{Type: t, Period: op.Period}, nil
	case "macd":
		if op.Fast == 0 {
			op.Fast = 12
		}
		if op.Slow == 0 {
			op.Slow = 26
		}
		if op.Signal == 0 {
			op.Signal = 9
		}
		if op.Fast < 1 || op.Slow < 1 || op.Signal < 1 || op.Fast >= op.Slow || op.Slow > maxIndicatorPeriod {
			return op, fmt.Errorf("invalid macd parameters: require 1 <= fast < slow <= %d and signal >= 1", maxIndicatorPeriod)
		}
		if op.Field == "" {
			op.Field = "macd"
		}
		if op.Field != "macd" && op.Field != "signal" && op.Field != "histogram" {
			return op, fmt.Errorf("invalid macd field %q: must be macd, signal, or histogram", op.Field)
		}
		return model.AlertOperand{Type: "macd", Fast: op.Fast, Slow: op.Slow, Signal: op.Signal, Field: op.Field}, nil
	case "bb":
		if op.Period == 0 {
			op.Period = 20
		}
		if op.Period < 1 || op.Period > maxIndicatorPeriod {
			return op, fmt.Errorf("period must be between 1 and %d", maxIndicatorPeriod)
		}
		if op.StdDev == 0 {
			op.StdDev = 2.0
		}
		if op.StdDev <= 0 || op.StdDev > 10 {
			return op, fmt.Errorf("std_dev must be between 0 and 10")
		}
		if op.Field == "" {
			op.Field = "middle"
		}
		if op.Field != "upper" && op.Field != "middle" && op.Field != "lower" {
			return op, fmt.Errorf("invalid bb field %q: must be upper, middle, or lower", op.Field)
		}
		return model.AlertOperand{Type: "bb", Period: op.Period, StdDev: op.StdDev, Field: op.Field}, nil
	default:
		return op, fmt.Errorf("invalid operand type %q", op.Type)
	}
}

func normalizeChartConfig(cfg *model.ChartConfig, defaultTF string) (*model.ChartConfig, error) {
	if cfg == nil {
		return nil, nil
	}
	out := *cfg

	tfRaw := strings.TrimSpace(out.Timeframe)
	if tfRaw == "" {
		if defaultTF != "" {
			tfRaw = defaultTF
		} else {
			tfRaw = defaultChartTimeframe
		}
	}
	tf, ok := tfCandle.ParseTimeframe(tfRaw)
	if !ok {
		return nil, fmt.Errorf("chart_config.timeframe %q is invalid", out.Timeframe)
	}
	out.Timeframe = string(tf)

	theme := strings.ToLower(strings.TrimSpace(out.Theme))
	if theme == "" {
		theme = defaultChartTheme
	}
	if !allowedChartThemes[theme] {
		return nil, fmt.Errorf("chart_config.theme %q is invalid: must be vela-dark, tradingview-dark, or tradingview-light", out.Theme)
	}
	out.Theme = theme

	if out.LastN == 0 {
		out.LastN = defaultChartLastN
	} else if out.LastN < minChartLastN {
		out.LastN = minChartLastN
	} else if out.LastN > maxChartLastN {
		out.LastN = maxChartLastN
	}

	if out.Width != 0 && (out.Width < 180 || out.Width > 3840) {
		return nil, fmt.Errorf("chart_config.width must be between 180 and 3840")
	}
	if out.Height != 0 && (out.Height < 140 || out.Height > 2160) {
		return nil, fmt.Errorf("chart_config.height must be between 140 and 2160")
	}

	if len(out.Indicators) > maxChartIndicators {
		return nil, fmt.Errorf("chart_config.indicators exceeds max %d", maxChartIndicators)
	}

	normInds := make([]model.ChartIndicatorConfig, len(out.Indicators))
	for i, ind := range out.Indicators {
		t := strings.ToLower(strings.TrimSpace(ind.Type))
		ind.Type = t
		switch t {
		case "sma", "ema":
			if ind.Period == 0 {
				ind.Period = 20
			}
			if ind.Period < 1 || ind.Period > maxIndicatorPeriod {
				return nil, fmt.Errorf("chart_config.indicators[%d].period must be between 1 and %d", i, maxIndicatorPeriod)
			}
		case "rsi", "atr":
			if ind.Period == 0 {
				ind.Period = 14
			}
			if ind.Period < 1 || ind.Period > maxIndicatorPeriod {
				return nil, fmt.Errorf("chart_config.indicators[%d].period must be between 1 and %d", i, maxIndicatorPeriod)
			}
		case "bb":
			if ind.Period == 0 {
				ind.Period = 20
			}
			if ind.Period < 1 || ind.Period > maxIndicatorPeriod {
				return nil, fmt.Errorf("chart_config.indicators[%d].period must be between 1 and %d", i, maxIndicatorPeriod)
			}
			if ind.StdDev == 0 {
				ind.StdDev = 2.0
			}
			if ind.StdDev <= 0 || ind.StdDev > 10 {
				return nil, fmt.Errorf("chart_config.indicators[%d].std_dev must be between 0 and 10", i)
			}
		case "macd":
			if ind.Fast == 0 {
				ind.Fast = 12
			}
			if ind.Slow == 0 {
				ind.Slow = 26
			}
			if ind.Signal == 0 {
				ind.Signal = 9
			}
			if ind.Fast < 1 || ind.Slow < 1 || ind.Signal < 1 || ind.Fast >= ind.Slow || ind.Slow > maxIndicatorPeriod {
				return nil, fmt.Errorf("chart_config.indicators[%d]: invalid macd parameters", i)
			}
		case "vwap", "obv":
		default:
			return nil, fmt.Errorf("chart_config.indicators[%d].type %q is invalid: allowed are sma, ema, bb, vwap, rsi, macd, atr, obv", i, ind.Type)
		}
		ind.Label = strings.TrimSpace(ind.Label)
		ind.Color = strings.TrimSpace(ind.Color)
		normInds[i] = ind
	}
	out.Indicators = normInds

	return &out, nil
}

func requiredBarsForAlert(a *model.PriceAlert) int {
	needed := defaultBufferBars
	considerPeriod := func(p int) {
		if w := p * 3; w > needed {
			needed = w
		}
	}
	for _, c := range a.Conditions {
		for _, op := range []model.AlertOperand{c.Left, c.Right} {
			switch op.Type {
			case "sma", "ema", "rsi", "bb", "atr":
				considerPeriod(op.Period)
			case "macd":
				considerPeriod(op.Slow + op.Signal)
			}
		}
	}
	if a.ChartConfig != nil && a.ChartConfig.Enabled {
		chartTF := a.ChartConfig.Timeframe
		if chartTF == "" && a.Timeframe != nil {
			chartTF = *a.Timeframe
		}
		if a.Timeframe != nil && chartTF == *a.Timeframe {
			if cNeed := chartclient.RequiredBars(a.ChartConfig); cNeed > needed {
				needed = cNeed
			}
		}
	}
	if needed > maxBufferBars {
		return maxBufferBars
	}
	return needed
}

func fetchBars(ctx context.Context, repo tfCandle.Repository, tf tfCandle.Timeframe, symbol string, count int) ([]analysis.Bar, error) {
	if count <= 0 {
		count = defaultBufferBars
	}
	if count > maxBufferBars {
		count = maxBufferBars
	}
	candles, err := repo.GetHistoryByCountback(ctx, tf, symbol, time.Now().UnixMilli(), count)
	if err != nil {
		return nil, err
	}
	byTime := make(map[int64]analysis.Bar, len(candles)+1)
	for _, c := range candles {
		if b, ok := parseTFCandleToBar(c); ok {
			byTime[b.Time] = b
		}
	}
	if live, liveErr := repo.GetLiveCandle(ctx, tf, symbol); liveErr == nil && live != nil {
		if b, ok := parseTFCandleToBar(*live); ok {
			byTime[b.Time] = b
		}
	}
	bars := make([]analysis.Bar, 0, len(byTime))
	for _, b := range byTime {
		bars = append(bars, b)
	}
	sort.Slice(bars, func(i, j int) bool {
		return bars[i].Time < bars[j].Time
	})
	return bars, nil
}

func mergeBars(existing, incoming []analysis.Bar, maxLen int) []analysis.Bar {
	byTime := make(map[int64]analysis.Bar, len(existing)+len(incoming))
	for _, b := range incoming {
		byTime[b.Time] = b
	}
	// Existing live bars take precedence for identical timestamps.
	for _, b := range existing {
		byTime[b.Time] = b
	}
	out := make([]analysis.Bar, 0, len(byTime))
	for _, b := range byTime {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Time < out[j].Time
	})
	if maxLen > 0 && len(out) > maxLen {
		out = out[len(out)-maxLen:]
	}
	return out
}

func parseTFCandleToBar(c tfCandle.TimeframeCandle) (analysis.Bar, bool) {
	o, errO := strconv.ParseFloat(c.O, 64)
	h, errH := strconv.ParseFloat(c.H, 64)
	l, errL := strconv.ParseFloat(c.L, 64)
	cl, errC := strconv.ParseFloat(c.C, 64)
	v, errV := strconv.ParseFloat(c.V, 64)
	if errO != nil || errH != nil || errL != nil || errC != nil || errV != nil {
		return analysis.Bar{}, false
	}
	return analysis.Bar{
		Time:   c.T,
		Open:   o,
		High:   h,
		Low:    l,
		Close:  cl,
		Volume: v,
	}, true
}
