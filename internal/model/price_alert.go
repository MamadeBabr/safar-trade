package model

import (
	"fmt"
	"strings"
	"time"
)

// AlertOperand represents either a numeric literal, the current price, or a technical indicator value.
type AlertOperand struct {
	Type   string   `json:"type" example:"ema" doc:"One of: number, price, sma, ema, rsi, macd, bb, atr, vwap, obv"`
	Value  *float64 `json:"value,omitempty" example:"20" doc:"Literal value when type is number"`
	Period int      `json:"period,omitempty" example:"20" doc:"Period for sma, ema, rsi, bb, atr"`
	Fast   int      `json:"fast,omitempty" example:"12" doc:"Fast EMA period for macd"`
	Slow   int      `json:"slow,omitempty" example:"26" doc:"Slow EMA period for macd"`
	Signal int      `json:"signal,omitempty" example:"9" doc:"Signal EMA period for macd"`
	StdDev float64  `json:"std_dev,omitempty" example:"2" doc:"Standard deviation multiplier for bb"`
	Field  string   `json:"field,omitempty" example:"histogram" doc:"Sub-field for macd (macd, signal, histogram) or bb (upper, middle, lower)"`
}

// Label returns a human-readable key for this operand (e.g. "ema(20)", "price", "50000").
func (o AlertOperand) Label() string {
	switch o.Type {
	case "number":
		if o.Value == nil {
			return "0"
		}
		return fmt.Sprintf("%g", *o.Value)
	case "price", "vwap", "obv":
		return o.Type
	case "sma", "ema", "rsi", "atr":
		return fmt.Sprintf("%s(%d)", o.Type, o.Period)
	case "macd":
		field := o.Field
		if field == "" {
			field = "macd"
		}
		return fmt.Sprintf("macd.%s(%d,%d,%d)", field, o.Fast, o.Slow, o.Signal)
	case "bb":
		field := o.Field
		if field == "" {
			field = "middle"
		}
		return fmt.Sprintf("bb.%s(%d,%g)", field, o.Period, o.StdDev)
	default:
		return o.Type
	}
}

// AlertCondition compares two operands using an operator.
type AlertCondition struct {
	Left  AlertOperand `json:"left"`
	Op    string       `json:"op" example:">" doc:"One of: >, >=, <, <=, cross, cross_above, cross_below"`
	Right AlertOperand `json:"right"`
}

// Label returns a compact human-readable representation of the condition.
func (c AlertCondition) Label() string {
	return fmt.Sprintf("%s %s %s", c.Left.Label(), c.Op, c.Right.Label())
}

// ChartIndicatorConfig specifies an indicator to draw on a generated alert chart PNG via svg-lib.
type ChartIndicatorConfig struct {
	Type      string  `json:"type" example:"ema" doc:"One of: sma, ema, bb, vwap, rsi, macd, atr, obv"`
	Period    int     `json:"period,omitempty" example:"20" doc:"Period for sma, ema, rsi, bb, atr"`
	StdDev    float64 `json:"std_dev,omitempty" example:"2" doc:"StdDev multiplier for bb"`
	Fast      int     `json:"fast,omitempty" example:"12" doc:"Fast period for macd"`
	Slow      int     `json:"slow,omitempty" example:"26" doc:"Slow period for macd"`
	Signal    int     `json:"signal,omitempty" example:"9" doc:"Signal period for macd"`
	Label     string  `json:"label,omitempty" doc:"Optional legend label override"`
	Color     string  `json:"color,omitempty" doc:"Optional hex color override"`
	LineWidth float64 `json:"line_width,omitempty" doc:"Optional line width in px"`
	Dashed    bool    `json:"dashed,omitempty" doc:"Render dashed line"`
	Opacity   float64 `json:"opacity,omitempty" doc:"Optional stroke opacity (0..1)"`
}

// ChartConfig configures optional PNG chart snapshot generation when an alert triggers.
type ChartConfig struct {
	Enabled    bool                   `json:"enabled" example:"true" doc:"Generate and attach a chart PNG when this alert triggers"`
	Timeframe  string                 `json:"timeframe,omitempty" example:"1h" doc:"Chart timeframe (defaults to alert timeframe or 15m)"`
	Theme      string                 `json:"theme,omitempty" example:"vela-dark" doc:"One of: vela-dark, tradingview-dark, tradingview-light"`
	Indicators []ChartIndicatorConfig `json:"indicators,omitempty" doc:"Indicators to plot on the generated chart (max 6)"`
	LastN      int                    `json:"last_n,omitempty" example:"180" doc:"Visible candles count (30..500, default 180)"`
	Width      int                    `json:"width,omitempty" example:"1200" doc:"Image width in px (180..3840, default 1200)"`
	Height     int                    `json:"height,omitempty" example:"640" doc:"Image height in px (140..2160; defaults to 640 or 820 with sub-panes)"`
}

// HasChart reports whether chart generation is explicitly enabled for this config.
func (c *ChartConfig) HasChart() bool {
	return c != nil && c.Enabled
}

// PriceAlert represents a user-defined price or compound indicator alert for a symbol.
type PriceAlert struct {
	ID              int64              `json:"id" db:"id"`
	UserID          int64              `json:"user_id" db:"user_id"`
	Symbol          string             `json:"symbol" db:"symbol"`
	Condition       string             `json:"condition" db:"condition"` // Legacy: "cross", "above", "below"; "compound" for indicator alerts
	TargetPrice     float64            `json:"target_price" db:"target_price"`
	Timeframe       *string            `json:"timeframe,omitempty" db:"timeframe"`
	MatchMode       string             `json:"match_mode" db:"match_mode"` // "all" (AND), "any" (OR)
	EvalOn          string             `json:"eval_on" db:"eval_on"`       // "close", "tick"
	Conditions      []AlertCondition   `json:"conditions,omitempty" db:"conditions"`
	ChartConfig     *ChartConfig       `json:"chart_config,omitempty" db:"chart_config"`
	Note            string             `json:"note,omitempty" db:"note"`
	IsActive        bool               `json:"is_active" db:"is_active"`
	TriggeredPrice  *float64           `json:"triggered_price,omitempty" db:"triggered_price"`
	TriggeredValues map[string]float64 `json:"triggered_values,omitempty" db:"triggered_values"`
	TriggeredAt     *time.Time         `json:"triggered_at,omitempty" db:"triggered_at"`
	CreatedAt       time.Time          `json:"created_at" db:"created_at"`
}

// IsCompound reports whether the alert uses structured conditions rather than the legacy single target price.
func (a *PriceAlert) IsCompound() bool {
	return len(a.Conditions) > 0
}

// Summary returns a concise human-readable description of the alert trigger rule.
func (a *PriceAlert) Summary() string {
	if !a.IsCompound() {
		return fmt.Sprintf("price %s %g", a.Condition, a.TargetPrice)
	}
	joiner := " AND "
	if strings.EqualFold(a.MatchMode, "any") {
		joiner = " OR "
	}
	parts := make([]string, len(a.Conditions))
	for i, c := range a.Conditions {
		parts[i] = c.Label()
	}
	return strings.Join(parts, joiner)
}

// CreatePriceAlertRequest is the payload for POST /api/v1/price-alerts.
// Provide either legacy (condition + target_price) OR structured (timeframe + conditions).
type CreatePriceAlertRequest struct {
	Symbol      string           `json:"symbol" validate:"required,min=2,max=32" example:"BTCUSDT"`
	Condition   string           `json:"condition,omitempty" example:"cross" doc:"Legacy simple alert condition: cross, above, below"`
	TargetPrice float64          `json:"target_price,omitempty" example:"50000" doc:"Legacy target price (required if conditions is omitted)"`
	Timeframe   string           `json:"timeframe,omitempty" example:"15m" doc:"Evaluation timeframe for indicator alerts (e.g. 1m, 5m, 15m, 1h, 4h, 1d)"`
	MatchMode   string           `json:"match_mode,omitempty" example:"all" doc:"How to combine conditions: all (AND, default) or any (OR)"`
	EvalOn      string           `json:"eval_on,omitempty" example:"close" doc:"When to evaluate indicator alerts: close (default) or tick"`
	Conditions  []AlertCondition `json:"conditions,omitempty" doc:"Structured price/indicator conditions (max 5)"`
	ChartConfig *ChartConfig     `json:"chart_config,omitempty" doc:"Optional PNG chart snapshot settings rendered via svg-lib"`
	Note        string           `json:"note,omitempty" validate:"omitempty,max=255" example:"Key breakout confluence"`
}
