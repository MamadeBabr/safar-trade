-- +goose Up
CREATE TABLE IF NOT EXISTS demo_accounts (
    id              BIGSERIAL PRIMARY KEY,
    user_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash      VARCHAR(64) NOT NULL UNIQUE,
    token_prefix    VARCHAR(20) NOT NULL DEFAULT '',
    name            VARCHAR(100) NOT NULL DEFAULT 'Demo Account',
    mode            VARCHAR(16) NOT NULL DEFAULT 'live', -- 'live' or 'replay'
    initial_balance DOUBLE PRECISION NOT NULL,
    balance         DOUBLE PRECISION NOT NULL,
    maker_fee_rate  DOUBLE PRECISION NOT NULL DEFAULT 0.0002,
    taker_fee_rate  DOUBLE PRECISION NOT NULL DEFAULT 0.0005,
    maint_margin_rate DOUBLE PRECISION NOT NULL DEFAULT 0.005,
    max_leverage    INT NOT NULL DEFAULT 100,
    total_fees      DOUBLE PRECISION NOT NULL DEFAULT 0,
    status          VARCHAR(16) NOT NULL DEFAULT 'active', -- 'active', 'expired', 'closed'
    starts_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at      TIMESTAMPTZ NOT NULL,
    closed_at       TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_demo_duration CHECK (expires_at <= starts_at + INTERVAL '7 days' + INTERVAL '1 second'),
    CONSTRAINT chk_demo_mode CHECK (mode IN ('live', 'replay')),
    CONSTRAINT chk_demo_status CHECK (status IN ('active', 'expired', 'closed')),
    CONSTRAINT chk_demo_max_leverage CHECK (max_leverage >= 1 AND max_leverage <= 100)
);

CREATE INDEX IF NOT EXISTS idx_demo_accounts_user_id ON demo_accounts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_demo_accounts_active_exp ON demo_accounts(expires_at) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS demo_positions (
    id                BIGSERIAL PRIMARY KEY,
    account_id        BIGINT NOT NULL REFERENCES demo_accounts(id) ON DELETE CASCADE,
    symbol            VARCHAR(32) NOT NULL,
    side              VARCHAR(8) NOT NULL, -- 'long' or 'short'
    margin_mode       VARCHAR(16) NOT NULL DEFAULT 'isolated', -- 'isolated' or 'cross'
    leverage          INT NOT NULL,
    qty               DOUBLE PRECISION NOT NULL,
    entry_price       DOUBLE PRECISION NOT NULL,
    initial_margin    DOUBLE PRECISION NOT NULL,
    maint_margin_rate DOUBLE PRECISION NOT NULL DEFAULT 0.005,
    liq_price         DOUBLE PRECISION NOT NULL,
    stop_loss         DOUBLE PRECISION,
    take_profit       DOUBLE PRECISION,
    open_fee          DOUBLE PRECISION NOT NULL DEFAULT 0,
    close_fee         DOUBLE PRECISION NOT NULL DEFAULT 0,
    exit_price        DOUBLE PRECISION,
    realized_pnl      DOUBLE PRECISION NOT NULL DEFAULT 0,
    roe_pct           DOUBLE PRECISION NOT NULL DEFAULT 0,
    status            VARCHAR(16) NOT NULL DEFAULT 'open', -- 'open', 'closed', 'liquidated'
    close_reason      VARCHAR(32) NOT NULL DEFAULT '',
    opened_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at         TIMESTAMPTZ,
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_demo_pos_side CHECK (side IN ('long', 'short')),
    CONSTRAINT chk_demo_pos_margin_mode CHECK (margin_mode IN ('isolated', 'cross')),
    CONSTRAINT chk_demo_pos_status CHECK (status IN ('open', 'closed', 'liquidated'))
);

CREATE INDEX IF NOT EXISTS idx_demo_positions_account ON demo_positions(account_id, status, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_demo_positions_open_symbol ON demo_positions(symbol) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS demo_orders (
    id            BIGSERIAL PRIMARY KEY,
    account_id    BIGINT NOT NULL REFERENCES demo_accounts(id) ON DELETE CASCADE,
    symbol        VARCHAR(32) NOT NULL,
    side          VARCHAR(8) NOT NULL, -- 'long' or 'short'
    order_type    VARCHAR(16) NOT NULL, -- 'market', 'limit', 'stop_market', 'stop_limit'
    margin_mode   VARCHAR(16) NOT NULL DEFAULT 'isolated',
    leverage      INT NOT NULL,
    qty           DOUBLE PRECISION NOT NULL,
    limit_price   DOUBLE PRECISION,
    stop_price    DOUBLE PRECISION,
    stop_loss     DOUBLE PRECISION,
    take_profit   DOUBLE PRECISION,
    locked_margin DOUBLE PRECISION NOT NULL DEFAULT 0,
    reserved_fee  DOUBLE PRECISION NOT NULL DEFAULT 0,
    status        VARCHAR(16) NOT NULL DEFAULT 'pending', -- 'pending', 'filled', 'canceled', 'rejected'
    reject_reason VARCHAR(255) NOT NULL DEFAULT '',
    position_id   BIGINT REFERENCES demo_positions(id) ON DELETE SET NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    filled_at     TIMESTAMPTZ,
    CONSTRAINT chk_demo_order_side CHECK (side IN ('long', 'short')),
    CONSTRAINT chk_demo_order_type CHECK (order_type IN ('market', 'limit', 'stop_market', 'stop_limit')),
    CONSTRAINT chk_demo_order_margin_mode CHECK (margin_mode IN ('isolated', 'cross')),
    CONSTRAINT chk_demo_order_status CHECK (status IN ('pending', 'filled', 'canceled', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_demo_orders_account ON demo_orders(account_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_demo_orders_pending_symbol ON demo_orders(symbol) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS demo_trades (
    id            BIGSERIAL PRIMARY KEY,
    account_id    BIGINT NOT NULL REFERENCES demo_accounts(id) ON DELETE CASCADE,
    position_id   BIGINT REFERENCES demo_positions(id) ON DELETE SET NULL,
    symbol        VARCHAR(32) NOT NULL,
    side          VARCHAR(8) NOT NULL,
    margin_mode   VARCHAR(16) NOT NULL,
    leverage      INT NOT NULL,
    qty           DOUBLE PRECISION NOT NULL,
    entry_price   DOUBLE PRECISION NOT NULL,
    exit_price    DOUBLE PRECISION NOT NULL,
    gross_pnl     DOUBLE PRECISION NOT NULL,
    fee           DOUBLE PRECISION NOT NULL,
    net_pnl       DOUBLE PRECISION NOT NULL,
    roe_pct       DOUBLE PRECISION NOT NULL,
    close_reason  VARCHAR(32) NOT NULL,
    hold_seconds  BIGINT NOT NULL DEFAULT 0,
    opened_at     TIMESTAMPTZ NOT NULL,
    closed_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_demo_trades_account ON demo_trades(account_id, closed_at DESC);

-- +goose Down
DROP TABLE IF EXISTS demo_trades;
DROP TABLE IF EXISTS demo_orders;
DROP TABLE IF EXISTS demo_positions;
DROP TABLE IF EXISTS demo_accounts;
