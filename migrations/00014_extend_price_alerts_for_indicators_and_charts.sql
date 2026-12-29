-- +goose Up
ALTER TABLE price_alerts
    ALTER COLUMN target_price SET DEFAULT 0,
    ADD COLUMN IF NOT EXISTS timeframe        VARCHAR(8),
    ADD COLUMN IF NOT EXISTS match_mode       VARCHAR(8) NOT NULL DEFAULT 'all',
    ADD COLUMN IF NOT EXISTS eval_on          VARCHAR(8) NOT NULL DEFAULT 'close',
    ADD COLUMN IF NOT EXISTS conditions       JSONB,
    ADD COLUMN IF NOT EXISTS chart_config     JSONB,
    ADD COLUMN IF NOT EXISTS triggered_values JSONB;

CREATE INDEX IF NOT EXISTS idx_price_alerts_active_symbol_tf
    ON price_alerts(symbol, timeframe)
    WHERE is_active = TRUE AND timeframe IS NOT NULL;

-- +goose Down
DROP INDEX IF EXISTS idx_price_alerts_active_symbol_tf;
ALTER TABLE price_alerts
    DROP COLUMN IF EXISTS triggered_values,
    DROP COLUMN IF EXISTS chart_config,
    DROP COLUMN IF EXISTS conditions,
    DROP COLUMN IF EXISTS eval_on,
    DROP COLUMN IF EXISTS match_mode,
    DROP COLUMN IF EXISTS timeframe;
