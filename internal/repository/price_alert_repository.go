package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/model"
)

// PriceAlertRepository persists user price and compound indicator alerts.
type PriceAlertRepository interface {
	Create(ctx context.Context, alert *model.PriceAlert) (*model.PriceAlert, error)
	ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error)
	ListActive(ctx context.Context) ([]model.PriceAlert, error)
	MarkTriggered(ctx context.Context, id int64, triggeredPrice float64, triggeredValues map[string]float64) (*model.PriceAlert, error)
	Delete(ctx context.Context, userID, id int64) error
}

type priceAlertRepository struct {
	pool *pgxpool.Pool
}

// NewPriceAlertRepository constructs a PostgreSQL-backed PriceAlertRepository.
func NewPriceAlertRepository(pool *pgxpool.Pool) PriceAlertRepository {
	return &priceAlertRepository{pool: pool}
}

const alertSelectColumns = `
	id, user_id, symbol, condition, target_price,
	timeframe, match_mode, eval_on, conditions, chart_config,
	note, is_active, triggered_price, triggered_values, triggered_at, created_at`

func (r *priceAlertRepository) Create(ctx context.Context, a *model.PriceAlert) (*model.PriceAlert, error) {
	var condJSON, chartJSON []byte
	var err error
	if len(a.Conditions) > 0 {
		condJSON, err = json.Marshal(a.Conditions)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal alert conditions: %w", err)
		}
	}
	if a.ChartConfig != nil {
		chartJSON, err = json.Marshal(a.ChartConfig)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal alert chart_config: %w", err)
		}
	}

	matchMode := a.MatchMode
	if matchMode == "" {
		matchMode = "all"
	}
	evalOn := a.EvalOn
	if evalOn == "" {
		evalOn = "close"
	}

	query := `
		INSERT INTO price_alerts (
			user_id, symbol, condition, target_price,
			timeframe, match_mode, eval_on, conditions, chart_config,
			note, is_active
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, TRUE)
		RETURNING` + alertSelectColumns + `;`

	row := r.pool.QueryRow(
		ctx, query,
		a.UserID, a.Symbol, a.Condition, a.TargetPrice,
		a.Timeframe, matchMode, evalOn, condJSON, chartJSON,
		a.Note,
	)
	out, err := scanAlertRow(row)
	if err != nil {
		return nil, fmt.Errorf("failed to create price alert: %w", err)
	}
	return out, nil
}

func (r *priceAlertRepository) ListByUser(ctx context.Context, userID int64) ([]model.PriceAlert, error) {
	query := `
		SELECT` + alertSelectColumns + `
		FROM price_alerts
		WHERE user_id = $1
		ORDER BY is_active DESC, created_at DESC
		LIMIT 100;`
	return r.scanAlerts(ctx, query, userID)
}

func (r *priceAlertRepository) ListActive(ctx context.Context) ([]model.PriceAlert, error) {
	query := `
		SELECT` + alertSelectColumns + `
		FROM price_alerts
		WHERE is_active = TRUE;`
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
		a, err := scanAlertRow(rows)
		if err != nil {
			return nil, fmt.Errorf("failed to scan price alert: %w", err)
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanAlertRow(scanner rowScanner) (*model.PriceAlert, error) {
	var a model.PriceAlert
	var condRaw, chartRaw, trigValRaw []byte
	if err := scanner.Scan(
		&a.ID, &a.UserID, &a.Symbol, &a.Condition, &a.TargetPrice,
		&a.Timeframe, &a.MatchMode, &a.EvalOn, &condRaw, &chartRaw,
		&a.Note, &a.IsActive, &a.TriggeredPrice, &trigValRaw, &a.TriggeredAt, &a.CreatedAt,
	); err != nil {
		return nil, err
	}
	if len(condRaw) > 0 {
		if err := json.Unmarshal(condRaw, &a.Conditions); err != nil {
			return nil, fmt.Errorf("failed to unmarshal conditions: %w", err)
		}
	}
	if len(chartRaw) > 0 {
		var cc model.ChartConfig
		if err := json.Unmarshal(chartRaw, &cc); err != nil {
			return nil, fmt.Errorf("failed to unmarshal chart_config: %w", err)
		}
		a.ChartConfig = &cc
	}
	if len(trigValRaw) > 0 {
		if err := json.Unmarshal(trigValRaw, &a.TriggeredValues); err != nil {
			return nil, fmt.Errorf("failed to unmarshal triggered_values: %w", err)
		}
	}
	return &a, nil
}

func (r *priceAlertRepository) MarkTriggered(ctx context.Context, id int64, triggeredPrice float64, triggeredValues map[string]float64) (*model.PriceAlert, error) {
	var trigJSON []byte
	var err error
	if len(triggeredValues) > 0 {
		trigJSON, err = json.Marshal(triggeredValues)
		if err != nil {
			return nil, fmt.Errorf("failed to marshal triggered_values: %w", err)
		}
	}
	query := `
		UPDATE price_alerts
		SET is_active = FALSE, triggered_price = $2, triggered_values = $3, triggered_at = NOW()
		WHERE id = $1 AND is_active = TRUE
		RETURNING` + alertSelectColumns + `;`
	return scanAlertRow(r.pool.QueryRow(ctx, query, id, triggeredPrice, trigJSON))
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
