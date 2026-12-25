package model

import "time"

// DefaultWatchlistSymbols is returned when a user has not saved a custom watchlist.
var DefaultWatchlistSymbols = []string{
	"BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT",
	"DOGEUSDT", "ADAUSDT", "AVAXUSDT", "LINKUSDT", "SUIUSDT",
}

// Watchlist represents a persisted per-user watchlist of trading symbols.
type Watchlist struct {
	UserID    int64     `json:"user_id" db:"user_id"`
	Symbols   []string  `json:"symbols" db:"symbols"`
	UpdatedAt time.Time `json:"updated_at" db:"updated_at"`
}

// WatchlistResponse is the API response returned for GET/PUT /api/v1/watchlist.
type WatchlistResponse struct {
	Symbols   []string   `json:"symbols" doc:"Ordered list of trading pair symbols in the watchlist"`
	IsDefault bool       `json:"is_default" doc:"True if returning the default watchlist because the user has not saved a custom one"`
	UpdatedAt *time.Time `json:"updated_at,omitempty"`
}

// UpdateWatchlistRequest is the request body for PUT /api/v1/watchlist.
type UpdateWatchlistRequest struct {
	Symbols []string `json:"symbols" validate:"max=50" doc:"Ordered list of trading pair symbols to save (max 50)"`
}
