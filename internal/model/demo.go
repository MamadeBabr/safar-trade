package model

import "time"

// DemoAccount represents a token-gated paper trading account (max 7-day duration).
type DemoAccount struct {
	ID              int64      `json:"id"`
	UserID          int64      `json:"user_id"`
	TokenHash       string     `json:"-"`
	TokenPrefix     string     `json:"token_prefix"`
	Name            string     `json:"name"`
	Mode            string     `json:"mode"` // "live" or "replay"
	InitialBalance  float64    `json:"initial_balance"`
	Balance         float64    `json:"balance"`
	MakerFeeRate    float64    `json:"maker_fee_rate"`
	TakerFeeRate    float64    `json:"taker_fee_rate"`
	MaintMarginRate float64    `json:"maint_margin_rate"`
	MaxLeverage     int        `json:"max_leverage"`
	TotalFees       float64    `json:"total_fees"`
	Status          string     `json:"status"` // "active", "expired", "closed"
	StartsAt        time.Time  `json:"starts_at"`
	ExpiresAt       time.Time  `json:"expires_at"`
	ClosedAt        *time.Time `json:"closed_at,omitempty"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

// DemoPosition represents an open, closed, or liquidated leveraged paper position.
type DemoPosition struct {
	ID              int64      `json:"id"`
	AccountID       int64      `json:"account_id"`
	Symbol          string     `json:"symbol"`
	Side            string     `json:"side"`        // "long" or "short"
	MarginMode      string     `json:"margin_mode"` // "isolated" or "cross"
	Leverage        int        `json:"leverage"`
	Qty             float64    `json:"qty"`
	EntryPrice      float64    `json:"entry_price"`
	InitialMargin   float64    `json:"initial_margin"`
	MaintMarginRate float64    `json:"maint_margin_rate"`
	LiqPrice        float64    `json:"liq_price"`
	StopLoss        *float64   `json:"stop_loss,omitempty"`
	TakeProfit      *float64   `json:"take_profit,omitempty"`
	OpenFee         float64    `json:"open_fee"`
	CloseFee        float64    `json:"close_fee"`
	ExitPrice       *float64   `json:"exit_price,omitempty"`
	RealizedPnL     float64    `json:"realized_pnl"`
	ROEPct          float64    `json:"roe_pct"`
	Status          string     `json:"status"` // "open", "closed", "liquidated"
	CloseReason     string     `json:"close_reason,omitempty"`
	OpenedAt        time.Time  `json:"opened_at"`
	ClosedAt        *time.Time `json:"closed_at,omitempty"`
	UpdatedAt       time.Time  `json:"updated_at"`

	// Live mark metrics computed on read.
	MarkPrice     float64 `json:"mark_price,omitempty"`
	UnrealizedPnL float64 `json:"unrealized_pnl,omitempty"`
	LiveROEPct    float64 `json:"live_roe_pct,omitempty"`
}

// DemoOrder represents a market, limit, stop_market, or stop_limit demo order.
type DemoOrder struct {
	ID           int64      `json:"id"`
	AccountID    int64      `json:"account_id"`
	Symbol       string     `json:"symbol"`
	Side         string     `json:"side"`       // "long" or "short"
	OrderType    string     `json:"order_type"` // "market", "limit", "stop_market", "stop_limit"
	MarginMode   string     `json:"margin_mode"`
	Leverage     int        `json:"leverage"`
	Qty          float64    `json:"qty"`
	LimitPrice   *float64   `json:"limit_price,omitempty"`
	StopPrice    *float64   `json:"stop_price,omitempty"`
	StopLoss     *float64   `json:"stop_loss,omitempty"`
	TakeProfit   *float64   `json:"take_profit,omitempty"`
	LockedMargin float64    `json:"locked_margin"`
	ReservedFee  float64    `json:"reserved_fee"`
	Status       string     `json:"status"` // "pending", "filled", "canceled", "rejected"
	RejectReason string     `json:"reject_reason,omitempty"`
	PositionID   *int64     `json:"position_id,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	FilledAt     *time.Time `json:"filled_at,omitempty"`
}

// DemoTrade is an immutable record of a closed, partially closed, or liquidated trade.
type DemoTrade struct {
	ID          int64     `json:"id"`
	AccountID   int64     `json:"account_id"`
	PositionID  *int64    `json:"position_id,omitempty"`
	Symbol      string    `json:"symbol"`
	Side        string    `json:"side"`
	MarginMode  string    `json:"margin_mode"`
	Leverage    int       `json:"leverage"`
	Qty         float64   `json:"qty"`
	EntryPrice  float64   `json:"entry_price"`
	ExitPrice   float64   `json:"exit_price"`
	GrossPnL    float64   `json:"gross_pnl"`
	Fee         float64   `json:"fee"`
	NetPnL      float64   `json:"net_pnl"`
	ROEPct      float64   `json:"roe_pct"`
	CloseReason string    `json:"close_reason"`
	HoldSeconds int64     `json:"hold_seconds"`
	OpenedAt    time.Time `json:"opened_at"`
	ClosedAt    time.Time `json:"closed_at"`
}

// EquityPoint represents a timestamped account equity snapshot for charting.
type EquityPoint struct {
	Time   time.Time `json:"time"`
	Equity float64   `json:"equity"`
}

// DemoAccountStats summarizes trading performance over closed trades.
type DemoAccountStats struct {
	TotalTrades    int           `json:"total_trades"`
	WinningTrades  int           `json:"winning_trades"`
	LosingTrades   int           `json:"losing_trades"`
	Liquidations   int           `json:"liquidations"`
	WinRatePct     float64       `json:"win_rate_pct"`
	ProfitFactor   float64       `json:"profit_factor"`
	TotalNetPnL    float64       `json:"total_net_pnl"`
	TotalFees      float64       `json:"total_fees"`
	ReturnPct      float64       `json:"return_pct"`
	MaxDrawdownPct float64       `json:"max_drawdown_pct"`
	BestTradePnL   float64       `json:"best_trade_pnl"`
	WorstTradePnL  float64       `json:"worst_trade_pnl"`
	AvgHoldSeconds float64       `json:"avg_hold_seconds"`
	EquityCurve    []EquityPoint `json:"equity_curve"`
}

// DemoAccountSummary is the full dashboard payload for an active or historical demo account.
type DemoAccountSummary struct {
	Account          DemoAccount      `json:"account"`
	Equity           float64          `json:"equity"`
	AvailableMargin  float64          `json:"available_margin"`
	UsedMargin       float64          `json:"used_margin"`
	LockedOrderFunds float64          `json:"locked_order_funds"`
	UnrealizedPnL    float64          `json:"unrealized_pnl"`
	MarginRatioPct   float64          `json:"margin_ratio_pct"`
	RemainingSeconds int64            `json:"remaining_seconds"`
	Positions        []DemoPosition   `json:"positions"`
	PendingOrders    []DemoOrder      `json:"pending_orders"`
	Trades           []DemoTrade      `json:"trades"`
	Stats            DemoAccountStats `json:"stats"`
}

// CreateDemoAccountRequest requests a new token-gated demo account (duration capped at 7 days).
type CreateDemoAccountRequest struct {
	Name           string  `json:"name,omitempty" example:"BTC Scalping Demo" doc:"Optional label for the demo account"`
	Mode           string  `json:"mode,omitempty" example:"live" doc:"Trading mode: live or replay"`
	InitialBalance float64 `json:"initial_balance,omitempty" example:"10000" doc:"Starting virtual balance (100 to 1000000, default 10000)"`
	DurationHours  int     `json:"duration_hours,omitempty" example:"168" doc:"Account duration in hours (1 to 168 = 7 days, default 168)"`
	MaxLeverage    int     `json:"max_leverage,omitempty" example:"100" doc:"Maximum allowed leverage (1 to 100, default 100)"`
}

// CreateDemoAccountResponse returns the newly created demo account along with its one-time raw token.
type CreateDemoAccountResponse struct {
	Account DemoAccount `json:"account"`
	Token   string      `json:"token" doc:"One-time raw demo access token (st_demo_...)"`
}

// ActivateDemoTokenRequest validates and retrieves a demo account using its raw token.
type ActivateDemoTokenRequest struct {
	Token string `json:"token" validate:"required" doc:"Raw demo access token (st_demo_...)"`
}

// PlaceDemoOrderRequest represents a new demo trade order.
type PlaceDemoOrderRequest struct {
	Symbol      string   `json:"symbol" validate:"required" example:"BTCUSDT"`
	Side        string   `json:"side" validate:"required" example:"long" doc:"long or short"`
	OrderType   string   `json:"order_type" example:"market" doc:"market, limit, stop_market, or stop_limit"`
	MarginMode  string   `json:"margin_mode,omitempty" example:"isolated" doc:"isolated or cross (default isolated)"`
	Leverage    int      `json:"leverage" example:"10" doc:"1 to account max_leverage"`
	Qty         float64  `json:"qty" validate:"required" example:"0.1" doc:"Base asset quantity"`
	LimitPrice  *float64 `json:"limit_price,omitempty" doc:"Required for limit and stop_limit orders"`
	StopPrice   *float64 `json:"stop_price,omitempty" doc:"Required for stop_market and stop_limit orders"`
	StopLoss    *float64 `json:"stop_loss,omitempty" doc:"Optional stop-loss price"`
	TakeProfit  *float64 `json:"take_profit,omitempty" doc:"Optional take-profit price"`
	ReplayPrice *float64 `json:"replay_price,omitempty" doc:"Current replay candle price (accepted ONLY for replay-mode accounts)"`
}

// CloseDemoPositionRequest closes an open position fully or partially.
type CloseDemoPositionRequest struct {
	ClosePct    float64  `json:"close_pct,omitempty" example:"100" doc:"Percentage to close (1 to 100, default 100)"`
	ReplayPrice *float64 `json:"replay_price,omitempty" doc:"Current replay candle price (accepted ONLY for replay-mode accounts)"`
}

// UpdateDemoPositionSLTPRequest modifies stop-loss and/or take-profit on an open position.
type UpdateDemoPositionSLTPRequest struct {
	StopLoss   *float64 `json:"stop_loss,omitempty" doc:"New stop-loss price (null or 0 clears)"`
	TakeProfit *float64 `json:"take_profit,omitempty" doc:"New take-profit price (null or 0 clears)"`
}

// ReplayStepRequest advances a replay-mode demo account with the latest candle OHLC so triggers execute server-side.
type ReplayStepRequest struct {
	Symbol string  `json:"symbol" validate:"required" example:"BTCUSDT"`
	Low    float64 `json:"low" validate:"required"`
	High   float64 `json:"high" validate:"required"`
	Close  float64 `json:"close" validate:"required"`
}

// ReplayStepResponse reports any events triggered during a replay candle step.
type ReplayStepResponse struct {
	TriggeredLiquidations int `json:"triggered_liquidations"`
	TriggeredStops        int `json:"triggered_stops"`
	TriggeredTakes        int `json:"triggered_takes"`
	FilledOrders          int `json:"filled_orders"`
}
