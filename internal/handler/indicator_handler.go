package handler

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/hossen/safar-trade/internal/analysis"
	tfCandle "github.com/hossen/safar-trade/internal/processing/candle"
)

// IndicatorHandler serves computed technical indicators derived from historical and live candles.
type IndicatorHandler struct {
	candleRepo tfCandle.Repository
}

// NewIndicatorHandler constructs an IndicatorHandler.
func NewIndicatorHandler(candleRepo tfCandle.Repository) *IndicatorHandler {
	return &IndicatorHandler{candleRepo: candleRepo}
}

// IndicatorInput defines the query parameters for retrieving technical indicators.
type IndicatorInput struct {
	Symbol     string `query:"symbol" required:"true" example:"BTCUSDT" doc:"Trading pair symbol (e.g. BTCUSDT)"`
	Timeframe  string `query:"timeframe" required:"true" example:"15m" doc:"Bar interval: 1m, 5m, 15m, 30m, 60m/1h, 240m/4h, 1d, 1w, 1M"`
	Countback  int    `query:"countback" default:"200" minimum:"1" maximum:"1000" example:"200" doc:"Number of bars backwards from current time"`
	Indicators string `query:"indicators" example:"sma,ema,rsi,macd,bb,atr,vwap,obv" doc:"Optional comma-separated indicator list (empty = all)"`
}

// IndicatorResponseBody is the JSON response payload for GET /api/v1/data/indicators.
type IndicatorResponseBody struct {
	Symbol      string                    `json:"symbol" example:"BTCUSDT"`
	Timeframe   string                    `json:"timeframe" example:"15m"`
	Count       int                       `json:"count" example:"200"`
	LatestTime  int64                     `json:"latest_time" example:"1700086400000"`
	LatestClose float64                   `json:"latest_close" example:"42500.5"`
	Indicators  analysis.IndicatorSummary `json:"indicators"`
}

// RegisterRoutes registers OpenAPI 3.1 endpoints for technical indicator calculations.
func (h *IndicatorHandler) RegisterRoutes(api huma.API, subRequiredMW huma.Middlewares) {
	huma.Register(api, huma.Operation{
		OperationID: "get-market-indicators",
		Method:      http.MethodGet,
		Path:        "/api/v1/data/indicators",
		Summary:     "Get computed technical indicators (Subscription required)",
		Description: "Computes technical indicators (SMA20, EMA20, RSI14, MACD, Bollinger Bands, ATR14, VWAP, OBV) from historical candles and the live in-progress bar.",
		Tags:        []string{"Protected Market Data"},
		Middlewares: subRequiredMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *IndicatorInput) (*struct {
		Body IndicatorResponseBody
	}, error) {
		symbol := strings.ToUpper(strings.TrimSpace(input.Symbol))
		if symbol == "" {
			return nil, huma.Error400BadRequest("symbol is required")
		}

		tf, ok := tfCandle.ParseTimeframe(strings.TrimSpace(input.Timeframe))
		if !ok {
			return nil, huma.Error400BadRequest(fmt.Sprintf(
				"invalid timeframe %q. Supported intervals: 1m, 5m, 15m, 30m, 60m (1h), 240m (4h), 1d, 1w, 1M",
				input.Timeframe,
			))
		}

		count := input.Countback
		if count <= 0 {
			count = 200
		}
		if count > 1000 {
			count = 1000
		}

		candles, err := h.candleRepo.GetHistoryByCountback(ctx, tf, symbol, time.Now().UnixMilli(), count)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to retrieve candlestick history: " + err.Error())
		}

		barsByTime := make(map[int64]analysis.Bar, len(candles)+1)
		for _, c := range candles {
			if b, ok := parseCandleToBar(c); ok {
				barsByTime[b.Time] = b
			}
		}

		if liveCandle, err := h.candleRepo.GetLiveCandle(ctx, tf, symbol); err == nil && liveCandle != nil {
			if b, ok := parseCandleToBar(*liveCandle); ok {
				barsByTime[b.Time] = b
			}
		}

		bars := make([]analysis.Bar, 0, len(barsByTime))
		for _, b := range barsByTime {
			bars = append(bars, b)
		}
		sort.Slice(bars, func(i, j int) bool {
			return bars[i].Time < bars[j].Time
		})

		var requested []string
		if strings.TrimSpace(input.Indicators) != "" {
			for _, part := range strings.Split(input.Indicators, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					requested = append(requested, trimmed)
				}
			}
		}

		summary := analysis.ComputeSummary(bars, requested)

		var latestTime int64
		var latestClose float64
		if len(bars) > 0 {
			last := bars[len(bars)-1]
			latestTime = last.Time
			latestClose = last.Close
		}

		return &struct {
			Body IndicatorResponseBody
		}{
			Body: IndicatorResponseBody{
				Symbol:      symbol,
				Timeframe:   string(tf),
				Count:       len(bars),
				LatestTime:  latestTime,
				LatestClose: latestClose,
				Indicators:  summary,
			},
		}, nil
	})
}

func parseCandleToBar(c tfCandle.TimeframeCandle) (analysis.Bar, bool) {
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
