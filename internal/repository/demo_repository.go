package repository

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/model"
)

// DemoRepository persists demo accounts, orders, positions, and closed trades.
type DemoRepository interface {
	CreateAccount(ctx context.Context, acc *model.DemoAccount) (*model.DemoAccount, error)
	GetAccountByID(ctx context.Context, userID, id int64) (*model.DemoAccount, error)
	GetAccountByIDInternal(ctx context.Context, id int64) (*model.DemoAccount, error)
	GetAccountByTokenHash(ctx context.Context, userID int64, tokenHash string) (*model.DemoAccount, error)
	ListAccountsByUser(ctx context.Context, userID int64) ([]model.DemoAccount, error)
	ListDueExpiredAccounts(ctx context.Context, now time.Time) ([]model.DemoAccount, error)
	UpdateAccountStatus(ctx context.Context, id int64, status string, closedAt time.Time) error

	ListOpenPositionsByAccount(ctx context.Context, accountID int64) ([]model.DemoPosition, error)
	ListAllOpenPositions(ctx context.Context) ([]model.DemoPosition, error)
	GetPositionByID(ctx context.Context, accountID, positionID int64) (*model.DemoPosition, error)
	UpdatePositionSLTP(ctx context.Context, accountID, positionID int64, sl, tp *float64) (*model.DemoPosition, error)

	ListPendingOrdersByAccount(ctx context.Context, accountID int64) ([]model.DemoOrder, error)
	ListAllPendingOrders(ctx context.Context) ([]model.DemoOrder, error)
	ListRecentTradesByAccount(ctx context.Context, accountID int64, limit int) ([]model.DemoTrade, error)

	// Transactional trading operations.
	OpenMarketPositionTx(ctx context.Context, accID int64, order *model.DemoOrder, pos *model.DemoPosition) (*model.DemoOrder, *model.DemoPosition, *model.DemoAccount, error)
	CreatePendingOrderTx(ctx context.Context, accID int64, order *model.DemoOrder) (*model.DemoOrder, *model.DemoAccount, error)
	CancelOrderTx(ctx context.Context, accID, orderID int64) (*model.DemoOrder, *model.DemoAccount, error)
	FillPendingOrderTx(ctx context.Context, orderID int64, fillPrice float64, liqPrice float64, openFee float64) (*model.DemoOrder, *model.DemoPosition, *model.DemoAccount, error)
	ClosePositionTx(ctx context.Context, posID int64, exitPrice, closeFee, closePct float64, grossPnL, netPnL, roePct float64, reason string, isLiquidation bool) (*model.DemoPosition, *model.DemoTrade, *model.DemoAccount, error)
}

type demoRepository struct {
	pool *pgxpool.Pool
}

// NewDemoRepository constructs a PostgreSQL-backed DemoRepository.
func NewDemoRepository(pool *pgxpool.Pool) DemoRepository {
	return &demoRepository{pool: pool}
}

func scanAccount(row pgx.Row) (*model.DemoAccount, error) {
	var a model.DemoAccount
	err := row.Scan(
		&a.ID, &a.UserID, &a.TokenHash, &a.TokenPrefix, &a.Name, &a.Mode,
		&a.InitialBalance, &a.Balance, &a.MakerFeeRate, &a.TakerFeeRate,
		&a.MaintMarginRate, &a.MaxLeverage, &a.TotalFees, &a.Status,
		&a.StartsAt, &a.ExpiresAt, &a.ClosedAt, &a.CreatedAt, &a.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &a, nil
}

const accountCols = `id, user_id, token_hash, token_prefix, name, mode, initial_balance, balance, maker_fee_rate, taker_fee_rate, maint_margin_rate, max_leverage, total_fees, status, starts_at, expires_at, closed_at, created_at, updated_at`

func (r *demoRepository) CreateAccount(ctx context.Context, acc *model.DemoAccount) (*model.DemoAccount, error) {
	query := fmt.Sprintf(`
		INSERT INTO demo_accounts (
			user_id, token_hash, token_prefix, name, mode,
			initial_balance, balance, maker_fee_rate, taker_fee_rate,
			maint_margin_rate, max_leverage, status, starts_at, expires_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active',$12,$13)
		RETURNING %s;
	`, accountCols)
	out, err := scanAccount(r.pool.QueryRow(ctx, query,
		acc.UserID, acc.TokenHash, acc.TokenPrefix, acc.Name, acc.Mode,
		acc.InitialBalance, acc.Balance, acc.MakerFeeRate, acc.TakerFeeRate,
		acc.MaintMarginRate, acc.MaxLeverage, acc.StartsAt, acc.ExpiresAt,
	))
	if err != nil {
		return nil, fmt.Errorf("failed to create demo account: %w", err)
	}
	return out, nil
}

func (r *demoRepository) GetAccountByID(ctx context.Context, userID, id int64) (*model.DemoAccount, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE id = $1 AND user_id = $2;`, accountCols)
	return scanAccount(r.pool.QueryRow(ctx, query, id, userID))
}

func (r *demoRepository) GetAccountByIDInternal(ctx context.Context, id int64) (*model.DemoAccount, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE id = $1;`, accountCols)
	return scanAccount(r.pool.QueryRow(ctx, query, id))
}

func (r *demoRepository) GetAccountByTokenHash(ctx context.Context, userID int64, tokenHash string) (*model.DemoAccount, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE token_hash = $1 AND user_id = $2;`, accountCols)
	return scanAccount(r.pool.QueryRow(ctx, query, tokenHash, userID))
}

func (r *demoRepository) ListAccountsByUser(ctx context.Context, userID int64) ([]model.DemoAccount, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50;`, accountCols)
	rows, err := r.pool.Query(ctx, query, userID)
	if err != nil {
		return nil, fmt.Errorf("failed to list demo accounts: %w", err)
	}
	defer rows.Close()

	out := make([]model.DemoAccount, 0)
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

func (r *demoRepository) ListDueExpiredAccounts(ctx context.Context, now time.Time) ([]model.DemoAccount, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE status = 'active' AND expires_at <= $1;`, accountCols)
	rows, err := r.pool.Query(ctx, query, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.DemoAccount, 0)
	for rows.Next() {
		a, err := scanAccount(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *a)
	}
	return out, rows.Err()
}

func (r *demoRepository) UpdateAccountStatus(ctx context.Context, id int64, status string, closedAt time.Time) error {
	_, err := r.pool.Exec(ctx, `
		UPDATE demo_accounts SET status = $2, closed_at = $3, updated_at = NOW() WHERE id = $1;
	`, id, status, closedAt)
	return err
}

const positionCols = `id, account_id, symbol, side, margin_mode, leverage, qty, entry_price, initial_margin, maint_margin_rate, liq_price, stop_loss, take_profit, open_fee, close_fee, exit_price, realized_pnl, roe_pct, status, close_reason, opened_at, closed_at, updated_at`

func scanPosition(row pgx.Row) (*model.DemoPosition, error) {
	var p model.DemoPosition
	err := row.Scan(
		&p.ID, &p.AccountID, &p.Symbol, &p.Side, &p.MarginMode, &p.Leverage,
		&p.Qty, &p.EntryPrice, &p.InitialMargin, &p.MaintMarginRate, &p.LiqPrice,
		&p.StopLoss, &p.TakeProfit, &p.OpenFee, &p.CloseFee, &p.ExitPrice,
		&p.RealizedPnL, &p.ROEPct, &p.Status, &p.CloseReason,
		&p.OpenedAt, &p.ClosedAt, &p.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &p, nil
}

func (r *demoRepository) ListOpenPositionsByAccount(ctx context.Context, accountID int64) ([]model.DemoPosition, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_positions WHERE account_id = $1 AND status = 'open' ORDER BY opened_at DESC;`, positionCols)
	return r.scanPositions(ctx, query, accountID)
}

func (r *demoRepository) ListAllOpenPositions(ctx context.Context) ([]model.DemoPosition, error) {
	query := fmt.Sprintf(`
		SELECT %s FROM demo_positions p
		WHERE p.status = 'open'
		  AND EXISTS (SELECT 1 FROM demo_accounts a WHERE a.id = p.account_id AND a.status = 'active' AND a.mode = 'live');
	`, `p.id, p.account_id, p.symbol, p.side, p.margin_mode, p.leverage, p.qty, p.entry_price, p.initial_margin, p.maint_margin_rate, p.liq_price, p.stop_loss, p.take_profit, p.open_fee, p.close_fee, p.exit_price, p.realized_pnl, p.roe_pct, p.status, p.close_reason, p.opened_at, p.closed_at, p.updated_at`)
	return r.scanPositions(ctx, query)
}

func (r *demoRepository) scanPositions(ctx context.Context, query string, args ...any) ([]model.DemoPosition, error) {
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.DemoPosition, 0)
	for rows.Next() {
		p, err := scanPosition(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *p)
	}
	return out, rows.Err()
}

func (r *demoRepository) GetPositionByID(ctx context.Context, accountID, positionID int64) (*model.DemoPosition, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_positions WHERE id = $1 AND account_id = $2;`, positionCols)
	return scanPosition(r.pool.QueryRow(ctx, query, positionID, accountID))
}

func (r *demoRepository) UpdatePositionSLTP(ctx context.Context, accountID, positionID int64, sl, tp *float64) (*model.DemoPosition, error) {
	query := fmt.Sprintf(`
		UPDATE demo_positions
		SET stop_loss = $3, take_profit = $4, updated_at = NOW()
		WHERE id = $1 AND account_id = $2 AND status = 'open'
		RETURNING %s;
	`, positionCols)
	return scanPosition(r.pool.QueryRow(ctx, query, positionID, accountID, sl, tp))
}

const orderCols = `id, account_id, symbol, side, order_type, margin_mode, leverage, qty, limit_price, stop_price, stop_loss, take_profit, locked_margin, reserved_fee, status, reject_reason, position_id, created_at, updated_at, filled_at`

func scanOrder(row pgx.Row) (*model.DemoOrder, error) {
	var o model.DemoOrder
	err := row.Scan(
		&o.ID, &o.AccountID, &o.Symbol, &o.Side, &o.OrderType, &o.MarginMode,
		&o.Leverage, &o.Qty, &o.LimitPrice, &o.StopPrice, &o.StopLoss, &o.TakeProfit,
		&o.LockedMargin, &o.ReservedFee, &o.Status, &o.RejectReason, &o.PositionID,
		&o.CreatedAt, &o.UpdatedAt, &o.FilledAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &o, nil
}

func (r *demoRepository) ListPendingOrdersByAccount(ctx context.Context, accountID int64) ([]model.DemoOrder, error) {
	query := fmt.Sprintf(`SELECT %s FROM demo_orders WHERE account_id = $1 AND status = 'pending' ORDER BY created_at DESC;`, orderCols)
	return r.scanOrders(ctx, query, accountID)
}

func (r *demoRepository) ListAllPendingOrders(ctx context.Context) ([]model.DemoOrder, error) {
	query := `
		SELECT o.id, o.account_id, o.symbol, o.side, o.order_type, o.margin_mode, o.leverage, o.qty,
		       o.limit_price, o.stop_price, o.stop_loss, o.take_profit, o.locked_margin, o.reserved_fee,
		       o.status, o.reject_reason, o.position_id, o.created_at, o.updated_at, o.filled_at
		FROM demo_orders o
		WHERE o.status = 'pending'
		  AND EXISTS (SELECT 1 FROM demo_accounts a WHERE a.id = o.account_id AND a.status = 'active' AND a.mode = 'live');
	`
	return r.scanOrders(ctx, query)
}

func (r *demoRepository) scanOrders(ctx context.Context, query string, args ...any) ([]model.DemoOrder, error) {
	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.DemoOrder, 0)
	for rows.Next() {
		o, err := scanOrder(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *o)
	}
	return out, rows.Err()
}

func (r *demoRepository) ListRecentTradesByAccount(ctx context.Context, accountID int64, limit int) ([]model.DemoTrade, error) {
	if limit <= 0 || limit > 500 {
		limit = 200
	}
	const query = `
		SELECT id, account_id, position_id, symbol, side, margin_mode, leverage, qty,
		       entry_price, exit_price, gross_pnl, fee, net_pnl, roe_pct, close_reason,
		       hold_seconds, opened_at, closed_at
		FROM demo_trades
		WHERE account_id = $1
		ORDER BY closed_at DESC
		LIMIT $2;
	`
	rows, err := r.pool.Query(ctx, query, accountID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]model.DemoTrade, 0)
	for rows.Next() {
		var t model.DemoTrade
		if err := rows.Scan(
			&t.ID, &t.AccountID, &t.PositionID, &t.Symbol, &t.Side, &t.MarginMode,
			&t.Leverage, &t.Qty, &t.EntryPrice, &t.ExitPrice, &t.GrossPnL, &t.Fee,
			&t.NetPnL, &t.ROEPct, &t.CloseReason, &t.HoldSeconds, &t.OpenedAt, &t.ClosedAt,
		); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// Helper: compute available margin inside a transaction while locking the account row.
func lockedAvailableMarginTx(ctx context.Context, tx pgx.Tx, accID int64) (*model.DemoAccount, float64, error) {
	acc, err := scanAccount(tx.QueryRow(ctx,
		fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE id = $1 FOR UPDATE;`, accountCols), accID))
	if err != nil {
		return nil, 0, err
	}
	var usedMargin, lockedOrderFunds float64
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(initial_margin), 0) FROM demo_positions WHERE account_id = $1 AND status = 'open';
	`, accID).Scan(&usedMargin); err != nil {
		return nil, 0, err
	}
	if err := tx.QueryRow(ctx, `
		SELECT COALESCE(SUM(locked_margin + reserved_fee), 0) FROM demo_orders WHERE account_id = $1 AND status = 'pending';
	`, accID).Scan(&lockedOrderFunds); err != nil {
		return nil, 0, err
	}
	return acc, acc.Balance - usedMargin - lockedOrderFunds, nil
}

func (r *demoRepository) OpenMarketPositionTx(ctx context.Context, accID int64, order *model.DemoOrder, pos *model.DemoPosition) (*model.DemoOrder, *model.DemoPosition, *model.DemoAccount, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	acc, avail, err := lockedAvailableMarginTx(ctx, tx, accID)
	if err != nil {
		return nil, nil, nil, err
	}
	if acc.Status != "active" || time.Now().After(acc.ExpiresAt) {
		return nil, nil, nil, errors.New("demo account is not active or has expired")
	}
	needed := pos.InitialMargin + pos.OpenFee
	if avail+1e-9 < needed {
		return nil, nil, nil, fmt.Errorf("insufficient available margin: need %.2f, have %.2f", needed, avail)
	}

	// Deduct opening fee from balance and accumulate total_fees.
	updatedAcc, err := scanAccount(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE demo_accounts
		SET balance = balance - $2, total_fees = total_fees + $2, updated_at = NOW()
		WHERE id = $1
		RETURNING %s;
	`, accountCols), accID, pos.OpenFee))
	if err != nil {
		return nil, nil, nil, err
	}

	createdPos, err := scanPosition(tx.QueryRow(ctx, fmt.Sprintf(`
		INSERT INTO demo_positions (
			account_id, symbol, side, margin_mode, leverage, qty, entry_price,
			initial_margin, maint_margin_rate, liq_price, stop_loss, take_profit, open_fee, status
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open')
		RETURNING %s;
	`, positionCols),
		accID, pos.Symbol, pos.Side, pos.MarginMode, pos.Leverage, pos.Qty, pos.EntryPrice,
		pos.InitialMargin, pos.MaintMarginRate, pos.LiqPrice, pos.StopLoss, pos.TakeProfit, pos.OpenFee,
	))
	if err != nil {
		return nil, nil, nil, err
	}

	createdOrder, err := scanOrder(tx.QueryRow(ctx, fmt.Sprintf(`
		INSERT INTO demo_orders (
			account_id, symbol, side, order_type, margin_mode, leverage, qty,
			limit_price, stop_price, stop_loss, take_profit, locked_margin, reserved_fee,
			status, position_id, filled_at
		) VALUES ($1,$2,$3,'market',$4,$5,$6,$7,$8,$9,$10,0,0,'filled',$11,NOW())
		RETURNING %s;
	`, orderCols),
		accID, order.Symbol, order.Side, order.MarginMode, order.Leverage, order.Qty,
		order.LimitPrice, order.StopPrice, order.StopLoss, order.TakeProfit, createdPos.ID,
	))
	if err != nil {
		return nil, nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, nil, err
	}
	return createdOrder, createdPos, updatedAcc, nil
}

func (r *demoRepository) CreatePendingOrderTx(ctx context.Context, accID int64, order *model.DemoOrder) (*model.DemoOrder, *model.DemoAccount, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	acc, avail, err := lockedAvailableMarginTx(ctx, tx, accID)
	if err != nil {
		return nil, nil, err
	}
	if acc.Status != "active" || time.Now().After(acc.ExpiresAt) {
		return nil, nil, errors.New("demo account is not active or has expired")
	}
	needed := order.LockedMargin + order.ReservedFee
	if avail+1e-9 < needed {
		return nil, nil, fmt.Errorf("insufficient available margin: need %.2f, have %.2f", needed, avail)
	}

	createdOrder, err := scanOrder(tx.QueryRow(ctx, fmt.Sprintf(`
		INSERT INTO demo_orders (
			account_id, symbol, side, order_type, margin_mode, leverage, qty,
			limit_price, stop_price, stop_loss, take_profit, locked_margin, reserved_fee, status
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending')
		RETURNING %s;
	`, orderCols),
		accID, order.Symbol, order.Side, order.OrderType, order.MarginMode, order.Leverage, order.Qty,
		order.LimitPrice, order.StopPrice, order.StopLoss, order.TakeProfit, order.LockedMargin, order.ReservedFee,
	))
	if err != nil {
		return nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, err
	}
	return createdOrder, acc, nil
}

func (r *demoRepository) CancelOrderTx(ctx context.Context, accID, orderID int64) (*model.DemoOrder, *model.DemoAccount, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	updatedOrder, err := scanOrder(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE demo_orders
		SET status = 'canceled', locked_margin = 0, reserved_fee = 0, updated_at = NOW()
		WHERE id = $1 AND account_id = $2 AND status = 'pending'
		RETURNING %s;
	`, orderCols), orderID, accID))
	if err != nil {
		return nil, nil, err
	}

	acc, err := scanAccount(tx.QueryRow(ctx,
		fmt.Sprintf(`SELECT %s FROM demo_accounts WHERE id = $1;`, accountCols), accID))
	if err != nil {
		return nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, err
	}
	return updatedOrder, acc, nil
}

func (r *demoRepository) FillPendingOrderTx(ctx context.Context, orderID int64, fillPrice, liqPrice, openFee float64) (*model.DemoOrder, *model.DemoPosition, *model.DemoAccount, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	ord, err := scanOrder(tx.QueryRow(ctx, fmt.Sprintf(`
		SELECT %s FROM demo_orders WHERE id = $1 AND status = 'pending' FOR UPDATE;
	`, orderCols), orderID))
	if err != nil {
		return nil, nil, nil, err
	}

	acc, err := scanAccount(tx.QueryRow(ctx, fmt.Sprintf(`
		SELECT %s FROM demo_accounts WHERE id = $1 FOR UPDATE;
	`, accountCols), ord.AccountID))
	if err != nil {
		return nil, nil, nil, err
	}
	if acc.Status != "active" || time.Now().After(acc.ExpiresAt) {
		return nil, nil, nil, errors.New("demo account expired")
	}

	actualMargin := (ord.Qty * fillPrice) / float64(ord.Leverage)
	updatedAcc, err := scanAccount(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE demo_accounts
		SET balance = balance - $2, total_fees = total_fees + $2, updated_at = NOW()
		WHERE id = $1
		RETURNING %s;
	`, accountCols), acc.ID, openFee))
	if err != nil {
		return nil, nil, nil, err
	}

	pos, err := scanPosition(tx.QueryRow(ctx, fmt.Sprintf(`
		INSERT INTO demo_positions (
			account_id, symbol, side, margin_mode, leverage, qty, entry_price,
			initial_margin, maint_margin_rate, liq_price, stop_loss, take_profit, open_fee, status
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'open')
		RETURNING %s;
	`, positionCols),
		acc.ID, ord.Symbol, ord.Side, ord.MarginMode, ord.Leverage, ord.Qty, fillPrice,
		actualMargin, acc.MaintMarginRate, liqPrice, ord.StopLoss, ord.TakeProfit, openFee,
	))
	if err != nil {
		return nil, nil, nil, err
	}

	updatedOrder, err := scanOrder(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE demo_orders
		SET status = 'filled', locked_margin = 0, reserved_fee = 0, position_id = $2, filled_at = NOW(), updated_at = NOW()
		WHERE id = $1
		RETURNING %s;
	`, orderCols), ord.ID, pos.ID))
	if err != nil {
		return nil, nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, nil, err
	}
	return updatedOrder, pos, updatedAcc, nil
}

func (r *demoRepository) ClosePositionTx(ctx context.Context, posID int64, exitPrice, closeFee, closePct float64, grossPnL, netPnL, roePct float64, reason string, isLiquidation bool) (*model.DemoPosition, *model.DemoTrade, *model.DemoAccount, error) {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, nil, nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	pos, err := scanPosition(tx.QueryRow(ctx, fmt.Sprintf(`
		SELECT %s FROM demo_positions WHERE id = $1 AND status = 'open' FOR UPDATE;
	`, positionCols), posID))
	if err != nil {
		return nil, nil, nil, err
	}

	acc, err := scanAccount(tx.QueryRow(ctx, fmt.Sprintf(`
		SELECT %s FROM demo_accounts WHERE id = $1 FOR UPDATE;
	`, accountCols), pos.AccountID))
	if err != nil {
		return nil, nil, nil, err
	}

	fraction := closePct / 100.0
	if fraction <= 0 || fraction >= 0.9999 {
		fraction = 1.0
	}
	closedQty := pos.Qty * fraction
	closedMargin := pos.InitialMargin * fraction

	// Balance adjustment: add grossPnL - closeFee (never let balance drop below 0 for isolated liquidation).
	balanceDelta := grossPnL - closeFee
	if isLiquidation && pos.MarginMode == "isolated" {
		// Cap isolated loss at the position's initial margin (since openFee was already deducted).
		if balanceDelta < -closedMargin {
			balanceDelta = -closedMargin
			netPnL = -closedMargin
		}
	}
	newBalance := acc.Balance + balanceDelta
	if newBalance < 0 {
		newBalance = 0
	}

	updatedAcc, err := scanAccount(tx.QueryRow(ctx, fmt.Sprintf(`
		UPDATE demo_accounts
		SET balance = $2, total_fees = total_fees + $3, updated_at = NOW()
		WHERE id = $1
		RETURNING %s;
	`, accountCols), acc.ID, newBalance, closeFee))
	if err != nil {
		return nil, nil, nil, err
	}

	now := time.Now().UTC()
	holdSeconds := int64(now.Sub(pos.OpenedAt).Seconds())
	if holdSeconds < 0 {
		holdSeconds = 0
	}

	var updatedPos *model.DemoPosition
	if fraction < 1.0 {
		remainingQty := pos.Qty - closedQty
		remainingMargin := pos.InitialMargin - closedMargin
		updatedPos, err = scanPosition(tx.QueryRow(ctx, fmt.Sprintf(`
			UPDATE demo_positions
			SET qty = $2, initial_margin = $3, close_fee = close_fee + $4,
			    realized_pnl = realized_pnl + $5, updated_at = NOW()
			WHERE id = $1
			RETURNING %s;
		`, positionCols), pos.ID, remainingQty, remainingMargin, closeFee, netPnL))
	} else {
		newStatus := "closed"
		if isLiquidation {
			newStatus = "liquidated"
		}
		updatedPos, err = scanPosition(tx.QueryRow(ctx, fmt.Sprintf(`
			UPDATE demo_positions
			SET status = $2, exit_price = $3, close_fee = close_fee + $4,
			    realized_pnl = realized_pnl + $5, roe_pct = $6,
			    close_reason = $7, closed_at = NOW(), updated_at = NOW()
			WHERE id = $1
			RETURNING %s;
		`, positionCols), pos.ID, newStatus, exitPrice, closeFee, netPnL, roePct, reason))
	}
	if err != nil {
		return nil, nil, nil, err
	}

	var trade model.DemoTrade
	err = tx.QueryRow(ctx, `
		INSERT INTO demo_trades (
			account_id, position_id, symbol, side, margin_mode, leverage, qty,
			entry_price, exit_price, gross_pnl, fee, net_pnl, roe_pct,
			close_reason, hold_seconds, opened_at, closed_at
		) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NOW())
		RETURNING id, account_id, position_id, symbol, side, margin_mode, leverage, qty,
		          entry_price, exit_price, gross_pnl, fee, net_pnl, roe_pct,
		          close_reason, hold_seconds, opened_at, closed_at;
	`,
		acc.ID, pos.ID, pos.Symbol, pos.Side, pos.MarginMode, pos.Leverage, closedQty,
		pos.EntryPrice, exitPrice, grossPnL, closeFee, netPnL, roePct,
		reason, holdSeconds, pos.OpenedAt,
	).Scan(
		&trade.ID, &trade.AccountID, &trade.PositionID, &trade.Symbol, &trade.Side,
		&trade.MarginMode, &trade.Leverage, &trade.Qty, &trade.EntryPrice, &trade.ExitPrice,
		&trade.GrossPnL, &trade.Fee, &trade.NetPnL, &trade.ROEPct, &trade.CloseReason,
		&trade.HoldSeconds, &trade.OpenedAt, &trade.ClosedAt,
	)
	if err != nil {
		return nil, nil, nil, err
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, nil, nil, err
	}
	return updatedPos, &trade, updatedAcc, nil
}
