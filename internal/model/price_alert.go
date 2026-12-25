package model

import "time"

// PriceAlert represents a user-defined price crossing alert for a symbol.
type PriceAlert struct {
	ID             int64      `json:"id" db:"id"`
	UserID         int64      `json:"user_id" db:"user_id"`
	Symbol         string     `json:"symbol" db:"symbol"`
	Condition      string     `json:"condition" db:"condition"` // "cross", "above", "below"
	TargetPrice    float64    `json:"target_price" db:"target_price"`
	Note           string     `json:"note,omitempty" db:"note"`
	IsActive       bool       `json:"is_active" db:"is_active"`
	TriggeredPrice *float64   `json:"triggered_price,omitempty" db:"triggered_price"`
	TriggeredAt    *time.Time `json:"triggered_at,omitempty" db:"triggered_at"`
	CreatedAt      time.Time  `json:"created_at" db:"created_at"`
}

// CreatePriceAlertRequest is the payload for POST /api/v1/price-alerts.
type CreatePriceAlertRequest struct {
	Symbol      string  `json:"symbol" validate:"required,min=2,max=32" example:"BTCUSDT"`
	Condition   string  `json:"condition" validate:"omitempty" example:"cross" doc:"One of: cross, above, below (defaults to cross)"`
	TargetPrice float64 `json:"target_price" validate:"required,gt=0" example:"50000"`
	Note        string  `json:"note,omitempty" validate:"omitempty,max=255" example:"Key psychological level"`
}
