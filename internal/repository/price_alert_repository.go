package repository

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/model"
)

// PriceAlertRepository persists user price alerts.
type PriceAlertRepository interface {
	Create(ctx context.Context, alert *model.PriceAlert) (*model.PriceAlert, error)
	ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error)
	ListActive(ctx context.Context) ([]model.PriceAlert, error)
	MarkTriggered(ctx context.Context, id int64, triggeredPrice float64) (*model.PriceAlert, error)
	Delete(ctx context.Context, userID, id int64) error
}

type priceAlertRepository struct {
	pool *pgxpool.Pool
}

// NewPriceAlertRepository constructs a PostgreSQL-backed PriceAlertRepository.
func NewPriceAlertRepository(pool *pgxpool.Pool) PriceAlertRepository {
	return &priceAlertRepository{pool: pool}
}

func (r *priceAlertRepository) Create(ctx context.Context, a *model.PriceAlert) (*model.PriceAlert, error) {
	const query = `
		INSERT INTO price_alerts (user_id, symbol, condition, target_price, note, is_active)
		VALUES ($1, $2, $3, $4, $5, TRUE)
		RETURNING id, user_id, symbol, condition, target_price, note, is_active, triggered_price, triggered_at, created_at;
	`
	var out model.PriceAlert
	err := r.pool.QueryRow(ctx, query, a.UserID, a.Symbol, a.Condition, a.TargetPrice, a.Note).Scan(
		&out.ID, &out.UserID, &out.Symbol, &out.Condition, &out.TargetPrice,
		&out.Note, &out.IsActive, &out.TriggeredPrice, &out.TriggeredAt, &out.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to create price alert: %w", err)
	}
	return &out, nil
}

func (r *priceAlertRepository) ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error) {
	const query = `
		SELECT id, user_id, symbol, condition, target_price, note, is_active, triggered_price, triggered_at, created_at
		FROM price_alerts
		WHERE user_id = $1
		ORDER BY is_active DESC, created_at DESC
		LIMIT 100;
	`
	return r.scanAlerts(ctx, query, userID)
}

func (r *priceAlertRepository) ListActive(ctx context.Context) ([]model.PriceAlert, error) {
	const query = `
		SELECT id, user_id, symbol, condition, target_price, note, is_active, triggered_price, triggered_at, created_at
		FROM price_alerts
		WHERE is_active = TRUE;
	`
	return r.scanAlerts(ctx, query)
}

func (r *priceAlertRepository) scanAlerts(ctx context.Context, query string, args ...any) ([]model.PriceAlert, error) {
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("failed to query price alerts: %w", err)
	}
	defer rows.Close()

	out := make([]model.PriceAlert, 0)
	for rows.Next() {
		var a model.PriceAlert
		if err := rows.Scan(
			&a.ID, &a.UserID, &a.Symbol, &a.Condition, &a.TargetPrice,
			&a.Note, &a.IsActive, &a.TriggeredPrice, &a.TriggeredAt, &a.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("failed to scan price alert: %w", err)
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

func (r *priceAlertRepository) MarkTriggered(ctx context.Context, id int64, triggeredPrice float64) (*model.PriceAlert, error) {
	const query = `
		UPDATE price_alerts
		SET is_active = FALSE, triggered_price = $2, triggered_at = NOW()
		WHERE id = $1 AND is_active = TRUE
		RETURNING id, user_id, symbol, condition, target_price, note, is_active, triggered_price, triggered_at, created_at;
	`
	var out model.PriceAlert
	err := r.pool.QueryRow(ctx, query, id, triggeredPrice).Scan(
		&out.ID, &out.UserID, &out.Symbol, &out.Condition, &out.TargetPrice,
		&out.Note, &out.IsActive, &out.TriggeredPrice, &out.TriggeredAt, &out.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (r *priceAlertRepository) Delete(ctx context.Context, userID, id int64) error {
	const query = `DELETE FROM price_alerts WHERE id = $1 AND user_id = $2;`
	tag, err := r.pool.Exec(ctx, query, id, userID)
	if err != nil {
		return fmt.Errorf("failed to delete price alert: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return errors.New("price alert not found")
	}
	return nil
}
