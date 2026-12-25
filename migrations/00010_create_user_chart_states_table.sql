-- +goose Up
CREATE TABLE IF NOT EXISTS user_chart_states (
    id         BIGSERIAL PRIMARY KEY,
    user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    symbol     VARCHAR(64) NOT NULL,
    timeframe  VARCHAR(16) NOT NULL DEFAULT '15m',
    drawings   JSONB NOT NULL DEFAULT '{"version":1,"drawings":[]}'::jsonb,
    layout     JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, symbol)
);

CREATE INDEX IF NOT EXISTS idx_user_chart_states_user_id ON user_chart_states(user_id);

-- +goose Down
DROP TABLE IF EXISTS user_chart_states;
