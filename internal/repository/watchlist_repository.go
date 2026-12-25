package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/model"
)

// WatchlistRepository persists per-user symbol watchlists.
type WatchlistRepository interface {
	Get(ctx context.Context, userID int64) (*model.Watchlist, error)
	Upsert(ctx context.Context, userID int64, symbols []string) (*model.Watchlist, error)
}

type watchlistRepository struct {
	pool *pgxpool.Pool
}

// NewWatchlistRepository constructs a PostgreSQL-backed WatchlistRepository.
func NewWatchlistRepository(pool *pgxpool.Pool) WatchlistRepository {
	return &watchlistRepository{pool: pool}
}

func (r *watchlistRepository) Get(ctx context.Context, userID int64) (*model.Watchlist, error) {
	const query = `
		SELECT user_id, symbols, updated_at
		FROM user_watchlists
		WHERE user_id = $1;
	`
	var out model.Watchlist
	var rawSymbols []byte
	err := r.pool.QueryRow(ctx, query, userID).Scan(&out.UserID, &rawSymbols, &out.UpdatedAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("failed to get watchlist: %w", err)
	}
	if err := json.Unmarshal(rawSymbols, &out.Symbols); err != nil {
		return nil, fmt.Errorf("failed to decode watchlist symbols: %w", err)
	}
	return &out, nil
}

func (r *watchlistRepository) Upsert(ctx context.Context, userID int64, symbols []string) (*model.Watchlist, error) {
	rawSymbols, err := json.Marshal(symbols)
	if err != nil {
		return nil, fmt.Errorf("failed to encode watchlist symbols: %w", err)
	}

	const query = `
		INSERT INTO user_watchlists (user_id, symbols, updated_at)
		VALUES ($1, $2, NOW())
		ON CONFLICT (user_id) DO UPDATE
		SET symbols = EXCLUDED.symbols, updated_at = NOW()
		RETURNING user_id, symbols, updated_at;
	`
	var out model.Watchlist
	var returnedRaw []byte
	err = r.pool.QueryRow(ctx, query, userID, rawSymbols).Scan(&out.UserID, &returnedRaw, &out.UpdatedAt)
	if err != nil {
		return nil, fmt.Errorf("failed to save watchlist: %w", err)
	}
	if err := json.Unmarshal(returnedRaw, &out.Symbols); err != nil {
		return nil, fmt.Errorf("failed to decode saved watchlist symbols: %w", err)
	}
	return &out, nil
}
