package model

import (
	"encoding/json"
	"time"
)

// ChartState represents a persisted per-user chart state (drawings or global layout).
type ChartState struct {
	UserID    int64           `json:"user_id" db:"user_id"`
	Symbol    string          `json:"symbol" db:"symbol"`
	Timeframe string          `json:"timeframe" db:"timeframe"`
	Drawings  json.RawMessage `json:"drawings" db:"drawings"`
	Layout    json.RawMessage `json:"layout" db:"layout"`
	UpdatedAt time.Time       `json:"updated_at" db:"updated_at"`
}

// ChartStateResponse is the API response returned for GET/PUT /api/v1/chart-state.
type ChartStateResponse struct {
	Symbol    string          `json:"symbol" example:"BTCUSDT"`
	Timeframe string          `json:"timeframe" example:"15m"`
	Drawings  json.RawMessage `json:"drawings" doc:"Serialized Vela drawings document"`
	Layout    json.RawMessage `json:"layout" doc:"Serialized chart layout and renderer config"`
	UpdatedAt *time.Time      `json:"updated_at,omitempty"`
}

// UpsertChartStateRequest is the request body for PUT /api/v1/chart-state.
type UpsertChartStateRequest struct {
	Symbol    string          `json:"symbol" validate:"required,min=1,max=64" example:"BTCUSDT" doc:"Trading symbol or '__layout__' for global chart preferences"`
	Timeframe string          `json:"timeframe,omitempty" validate:"omitempty,max=16" example:"15m"`
	Drawings  json.RawMessage `json:"drawings,omitempty" doc:"Serialized Vela drawings document"`
	Layout    json.RawMessage `json:"layout,omitempty" doc:"Serialized chart layout and renderer config"`
}
