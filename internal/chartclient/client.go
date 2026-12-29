// Package chartclient provides an HTTP client for the standalone svg-lib chart rendering API.
package chartclient

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/hossen/safar-trade/internal/analysis"
	"github.com/hossen/safar-trade/internal/model"
)

const (
	defaultWidth   = 1200
	defaultHeight  = 640
	subPaneHeight  = 820
	defaultLastN   = 180
	defaultTheme   = "vela-dark"
	defaultTimeout = 10 * time.Second
	maxRespBytes   = 10 << 20 // 10 MB safety cap
)

// Client calls the svg-lib POST /chart endpoint to generate PNG snapshots.
// A nil client or empty endpoint acts as a safe no-op.
type Client struct {
	endpoint   string
	httpClient *http.Client
	logger     *slog.Logger
}

// NewClient creates a client pointing at endpoint (e.g. "http://127.0.0.1:5005/chart").
func NewClient(endpoint string, logger *slog.Logger) *Client {
	return &Client{
		endpoint:   strings.TrimSpace(endpoint),
		httpClient: &http.Client{Timeout: defaultTimeout},
		logger:     logger,
	}
}

// Enabled reports whether a chart API endpoint is configured.
func (c *Client) Enabled() bool {
	return c != nil && c.endpoint != ""
}

type chartCandle struct {
	O float64 `json:"o"`
	H float64 `json:"h"`
	L float64 `json:"l"`
	C float64 `json:"c"`
	V float64 `json:"v"`
	T int64   `json:"t"`
}

type chartRequest struct {
	Candles    []chartCandle    `json:"candles"`
	Format     string           `json:"format"`
	Symbol     string           `json:"symbol,omitempty"`
	Timeframe  string           `json:"timeframe,omitempty"`
	Theme      string           `json:"theme,omitempty"`
	Width      int              `json:"width,omitempty"`
	Height     int              `json:"height,omitempty"`
	LastN      int              `json:"lastN,omitempty"`
	Indicators []map[string]any `json:"indicators,omitempty"`
}

// RequiredBars returns how many bars should be fetched so indicators in cfg stay warmed up across LastN.
func RequiredBars(cfg *model.ChartConfig) int {
	lastN := defaultLastN
	if cfg != nil && cfg.LastN > 0 {
		lastN = clamp(cfg.LastN, 30, 500)
	}
	warmup := 60
	if cfg != nil {
		for _, ind := range cfg.Indicators {
			switch strings.ToLower(strings.TrimSpace(ind.Type)) {
			case "sma", "ema", "bb", "rsi", "atr":
				p := ind.Period
				if p <= 0 {
					p = defaultPeriod(ind.Type)
				}
				if w := p * 3; w > warmup {
					warmup = w
				}
			case "macd":
				slow := ind.Slow
				if slow <= 0 {
					slow = 26
				}
				sig := ind.Signal
				if sig <= 0 {
					sig = 9
				}
				if w := (slow + sig) * 3; w > warmup {
					warmup = w
				}
			}
		}
	}
	total := lastN + warmup
	if total > 1000 {
		return 1000
	}
	return total
}

// RenderPNG sends OHLCV bars and chart configuration to svg-lib and returns raw PNG bytes.
func (c *Client) RenderPNG(ctx context.Context, symbol, timeframe string, bars []analysis.Bar, cfg *model.ChartConfig) ([]byte, error) {
	if !c.Enabled() {
		return nil, nil
	}
	if len(bars) == 0 {
		return nil, fmt.Errorf("cannot render chart with no candles")
	}

	theme := defaultTheme
	lastN := defaultLastN
	width := defaultWidth
	height := 0
	var rawIndicators []model.ChartIndicatorConfig
	if cfg != nil {
		if t := strings.TrimSpace(cfg.Theme); t != "" {
			theme = t
		}
		if cfg.LastN > 0 {
			lastN = clamp(cfg.LastN, 30, 500)
		}
		if cfg.Width > 0 {
			width = clamp(cfg.Width, 180, 3840)
		}
		if cfg.Height > 0 {
			height = clamp(cfg.Height, 140, 2160)
		}
		rawIndicators = cfg.Indicators
	}
	if lastN > len(bars) {
		lastN = len(bars)
	}

	indicators, hasSubPane := mapIndicators(bars, rawIndicators)
	if height == 0 {
		if hasSubPane {
			height = subPaneHeight
		} else {
			height = defaultHeight
		}
	}

	candles := make([]chartCandle, len(bars))
	for i, b := range bars {
		candles[i] = chartCandle{O: b.Open, H: b.High, L: b.Low, C: b.Close, V: b.Volume, T: b.Time}
	}

	payload := chartRequest{
		Candles:    candles,
		Format:     "png",
		Symbol:     symbol,
		Timeframe:  timeframe,
		Theme:      theme,
		Width:      width,
		Height:     height,
		LastN:      lastN,
		Indicators: indicators,
	}

	body, err := json.Marshal(payload)
	if err != nil {
		return nil, fmt.Errorf("failed to encode chart request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.endpoint, bytes.NewReader(body))
	if err != nil {
		return nil, fmt.Errorf("failed to build chart request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("chart API request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		errBody, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("chart API returned %d: %s", resp.StatusCode, strings.TrimSpace(string(errBody)))
	}

	pngBytes, err := io.ReadAll(io.LimitReader(resp.Body, maxRespBytes))
	if err != nil {
		return nil, fmt.Errorf("failed to read chart PNG response: %w", err)
	}
	if len(pngBytes) == 0 {
		return nil, fmt.Errorf("chart API returned empty PNG")
	}
	return pngBytes, nil
}

func mapIndicators(bars []analysis.Bar, cfgs []model.ChartIndicatorConfig) ([]map[string]any, bool) {
	if len(cfgs) == 0 {
		return nil, false
	}
	out := make([]map[string]any, 0, len(cfgs))
	hasSubPane := false

	for _, ind := range cfgs {
		t := strings.ToLower(strings.TrimSpace(ind.Type))
		var m map[string]any

		switch t {
		case "sma", "ema":
			p := ind.Period
			if p <= 0 {
				p = 20
			}
			m = map[string]any{"type": t, "period": p}
		case "bb":
			p := ind.Period
			if p <= 0 {
				p = 20
			}
			sd := ind.StdDev
			if sd <= 0 {
				sd = 2.0
			}
			m = map[string]any{"type": "bb", "period": p, "stdDev": sd}
		case "vwap":
			m = map[string]any{"type": "vwap"}
		case "rsi":
			p := ind.Period
			if p <= 0 {
				p = 14
			}
			m = map[string]any{"type": "rsi", "period": p}
			hasSubPane = true
		case "macd":
			fast := ind.Fast
			if fast <= 0 {
				fast = 12
			}
			slow := ind.Slow
			if slow <= 0 {
				slow = 26
			}
			sig := ind.Signal
			if sig <= 0 {
				sig = 9
			}
			m = map[string]any{"type": "macd", "fast": fast, "slow": slow, "signal": sig}
			hasSubPane = true
		case "atr":
			p := ind.Period
			if p <= 0 {
				p = 14
			}
			label := ind.Label
			if label == "" {
				label = fmt.Sprintf("ATR %d", p)
			}
			m = map[string]any{
				"type":   "custom",
				"pane":   "subpane",
				"label":  label,
				"values": floatsToJSONSafe(analysis.ATR(bars, p)),
			}
			hasSubPane = true
		case "obv":
			label := ind.Label
			if label == "" {
				label = "OBV"
			}
			m = map[string]any{
				"type":   "custom",
				"pane":   "subpane",
				"label":  label,
				"values": floatsToJSONSafe(analysis.OBV(bars)),
			}
			hasSubPane = true
		default:
			continue
		}

		if ind.Label != "" {
			m["label"] = ind.Label
		}
		if ind.Color != "" {
			m["color"] = ind.Color
		}
		if ind.LineWidth > 0 {
			m["lineWidth"] = ind.LineWidth
		}
		if ind.Dashed {
			m["dashed"] = true
		}
		if ind.Opacity > 0 && ind.Opacity <= 1 {
			m["opacity"] = ind.Opacity
		}

		out = append(out, m)
	}

	return out, hasSubPane
}

func floatsToJSONSafe(series []float64) []*float64 {
	out := make([]*float64, len(series))
	for i, v := range series {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			c := v
			out[i] = &c
		}
	}
	return out
}

func defaultPeriod(indType string) int {
	switch strings.ToLower(strings.TrimSpace(indType)) {
	case "rsi", "atr":
		return 14
	default:
		return 20
	}
}

func clamp(v, min, max int) int {
	if v < min {
		return min
	}
	if v > max {
		return max
	}
	return v
}
