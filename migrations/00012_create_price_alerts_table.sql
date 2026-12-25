-- +goose Up
CREATE TABLE IF NOT EXISTS price_alerts (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    symbol          VARCHAR(32) NOT NULL,
    condition       VARCHAR(16) NOT NULL DEFAULT 'cross',
    target_price    DOUBLE PRECISION NOT NULL,
    note            VARCHAR(255) NOT NULL DEFAULT '',
    is_active       BOOLEAN NOT NULL DEFAULT TRUE,
    triggered_price DOUBLE PRECISION,
    triggered_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_price_alerts_user_id ON price_alerts(user_id);
CREATE INDEX IF NOT EXISTS idx_price_alerts_active_symbol ON price_alerts(symbol) WHERE is_active = TRUE;

-- +goose Down
DROP TABLE IF EXISTS price_alerts;
