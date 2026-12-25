package repository

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/model"
)

// ChartStateRepository persists per-user chart drawings and layout settings.
type ChartStateRepository interface {
	Get(ctx context.Context, userID int64, symbol string) (*model.ChartState, error)
	Upsert(ctx context.Context, state *model.ChartState) (*model.ChartState, error)
}

type chartStateRepository struct {
	pool *pgxpool.Pool
}

// NewChartStateRepository constructs a PostgreSQL-backed ChartStateRepository.
func NewChartStateRepository(pool *pgxpool.Pool) ChartStateRepository {
	return &chartStateRepository{pool: pool}
}

func (r *chartStateRepository) Get(ctx context.Context, userID int64, symbol string) (*model.ChartState, error) {
	const query = `
		SELECT user_id, symbol, timeframe, drawings, layout, updated_at
		FROM user_chart_states
		WHERE user_id = $1 AND symbol = $2;
	`
	var s model.ChartState
	err := r.pool.QueryRow(ctx, query, userID, symbol).Scan(
		&s.UserID,
		&s.Symbol,
		&s.Timeframe,
		&s.Drawings,
		&s.Layout,
		&s.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("failed to get chart state: %w", err)
	}
	return &s, nil
}

func (r *chartStateRepository) Upsert(ctx context.Context, state *model.ChartState) (*model.ChartState, error) {
	const query = `
		INSERT INTO user_chart_states (user_id, symbol, timeframe, drawings, layout, updated_at)
		VALUES ($1, $2, $3, $4, $5, NOW())
		ON CONFLICT (user_id, symbol) DO UPDATE
		SET
			timeframe  = EXCLUDED.timeframe,
			drawings   = EXCLUDED.drawings,
			layout     = EXCLUDED.layout,
			updated_at = NOW()
		RETURNING user_id, symbol, timeframe, drawings, layout, updated_at;
	`
	var out model.ChartState
	err := r.pool.QueryRow(
		ctx,
		query,
		state.UserID,
		state.Symbol,
		state.Timeframe,
		state.Drawings,
		state.Layout,
	).Scan(
		&out.UserID,
		&out.Symbol,
		&out.Timeframe,
		&out.Drawings,
		&out.Layout,
		&out.UpdatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to upsert chart state: %w", err)
	}
	return &out, nil
}
