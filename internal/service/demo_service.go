package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"time"

	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/repository"
)

// DemoEventNotifier broadcasts demo trading updates (order fills, SL/TP, liquidations, expiries) to a user's WebSocket.
type DemoEventNotifier func(userID int64, eventType string, title, message string, meta map[string]any)

// DemoService manages token-gated demo accounts, leveraged order execution, tick monitoring, and expiry.
type DemoService struct {
	repo     repository.DemoRepository
	logger   *slog.Logger
	notifier DemoEventNotifier

	mu            sync.Mutex
	openPositions map[string][]model.DemoPosition // symbol -> open positions (live accounts)
	pendingOrders map[string][]model.DemoOrder    // symbol -> pending orders (live accounts)
	accountUsers  map[int64]int64                 // accountID -> userID
	accountModes  map[int64]string                // accountID -> "live" | "replay"
	lastPrice     map[string]float64              // symbol -> latest live price
}

// NewDemoService constructs a DemoService.
func NewDemoService(repo repository.DemoRepository, logger *slog.Logger) *DemoService {
	return &DemoService{
		repo:          repo,
		logger:        logger,
		openPositions: make(map[string][]model.DemoPosition),
		pendingOrders: make(map[string][]model.DemoOrder),
		accountUsers:  make(map[int64]int64),
		accountModes:  make(map[int64]string),
		lastPrice:     make(map[string]float64),
	}
}

// SetNotifier installs the callback invoked on automated fills, closes, liquidations, and expirations.
func (s *DemoService) SetNotifier(fn DemoEventNotifier) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.notifier = fn
}

// LoadActive indexes all open positions and pending orders from active live accounts into memory.
func (s *DemoService) LoadActive(ctx context.Context) error {
	positions, err := s.repo.ListAllOpenPositions(ctx)
	if err != nil {
		return err
	}
	orders, err := s.repo.ListAllPendingOrders(ctx)
	if err != nil {
		return err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.openPositions = make(map[string][]model.DemoPosition)
	s.pendingOrders = make(map[string][]model.DemoOrder)
	for _, p := range positions {
		sym := strings.ToUpper(strings.TrimSpace(p.Symbol))
		s.openPositions[sym] = append(s.openPositions[sym], p)
	}
	for _, o := range orders {
		sym := strings.ToUpper(strings.TrimSpace(o.Symbol))
		s.pendingOrders[sym] = append(s.pendingOrders[sym], o)
	}

	if s.logger != nil {
		s.logger.Info("loaded active demo positions & orders into memory",
			slog.Int("positions", len(positions)),
			slog.Int("orders", len(orders)),
		)
	}
	return nil
}

func generateDemoToken() (raw, hash, prefix string, err error) {
	var b [20]byte
	if _, err = rand.Read(b[:]); err != nil {
		return "", "", "", err
	}
	raw = "st_demo_" + hex.EncodeToString(b[:])
	sum := sha256.Sum256([]byte(raw))
	hash = hex.EncodeToString(sum[:])
	prefix = raw[:14] + "..."
	return raw, hash, prefix, nil
}

func hashDemoToken(raw string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(raw)))
	return hex.EncodeToString(sum[:])
}

// CreateAccount creates a new token-gated demo account capped at 7 days (168 hours).
func (s *DemoService) CreateAccount(ctx context.Context, userID int64, req model.CreateDemoAccountRequest) (*model.CreateDemoAccountResponse, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Demo Account"
	}
	if len(name) > 100 {
		name = name[:100]
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "live"
	}
	if mode != "live" && mode != "replay" {
		return nil, fmt.Errorf("invalid mode %q: must be live or replay", req.Mode)
	}

	balance := req.InitialBalance
	if balance == 0 {
		balance = 10000
	}
	if balance < 100 || balance > 1_000_000 {
		return nil, errors.New("initial_balance must be between 100 and 1,000,000")
	}

	hours := req.DurationHours
	if hours == 0 {
		hours = MaxDemoDurationHours
	}
	if hours < 1 || hours > MaxDemoDurationHours {
		return nil, fmt.Errorf("duration_hours must be between 1 and %d (7 days)", MaxDemoDurationHours)
	}

	maxLev := req.MaxLeverage
	if maxLev == 0 {
		maxLev = MaxDemoLeverage
	}
	if maxLev < 1 || maxLev > MaxDemoLeverage {
		return nil, fmt.Errorf("max_leverage must be between 1 and %d", MaxDemoLeverage)
	}

	raw, hash, prefix, err := generateDemoToken()
	if err != nil {
		return nil, fmt.Errorf("failed to generate demo token: %w", err)
	}

	now := time.Now().UTC()
	created, err := s.repo.CreateAccount(ctx, &model.DemoAccount{
		UserID:          userID,
		TokenHash:       hash,
		TokenPrefix:     prefix,
		Name:            name,
		Mode:            mode,
		InitialBalance:  balance,
		Balance:         balance,
		MakerFeeRate:    DefaultMakerFeeRate,
		TakerFeeRate:    DefaultTakerFeeRate,
		MaintMarginRate: DefaultMaintMarginRate,
		MaxLeverage:     maxLev,
		StartsAt:        now,
		ExpiresAt:       now.Add(time.Duration(hours) * time.Hour),
	})
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	s.accountUsers[created.ID] = userID
	s.accountModes[created.ID] = created.Mode
	s.mu.Unlock()

	return &model.CreateDemoAccountResponse{
		Account: *created,
		Token:   raw,
	}, nil
}

// ActivateByToken resolves a user's demo account from its raw token.
func (s *DemoService) ActivateByToken(ctx context.Context, userID int64, rawToken string) (*model.DemoAccountSummary, error) {
	if strings.TrimSpace(rawToken) == "" {
		return nil, errors.New("token is required")
	}
	acc, err := s.repo.GetAccountByTokenHash(ctx, userID, hashDemoToken(rawToken))
	if err != nil {
		return nil, errors.New("demo token not found for this user")
	}
	return s.GetSummary(ctx, userID, acc.ID)
}

// ListAccounts returns all demo accounts belonging to a user.
func (s *DemoService) ListAccounts(ctx context.Context, userID int64) ([]model.DemoAccount, error) {
	return s.repo.ListAccountsByUser(ctx, userID)
}

// GetSummary returns the full dashboard summary with live unrealized P&L and analytics.
func (s *DemoService) GetSummary(ctx context.Context, userID, accountID int64) (*model.DemoAccountSummary, error) {
	acc, err := s.repo.GetAccountByID(ctx, userID, accountID)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	s.accountUsers[acc.ID] = userID
	s.accountModes[acc.ID] = acc.Mode
	pricesCopy := make(map[string]float64, len(s.lastPrice))
	for k, v := range s.lastPrice {
		pricesCopy[k] = v
	}
	s.mu.Unlock()

	positions, err := s.repo.ListOpenPositionsByAccount(ctx, acc.ID)
	if err != nil {
		return nil, err
	}
	orders, err := s.repo.ListPendingOrdersByAccount(ctx, acc.ID)
	if err != nil {
		return nil, err
	}
	trades, err := s.repo.ListRecentTradesByAccount(ctx, acc.ID, 200)
	if err != nil {
		return nil, err
	}

	var usedMargin, unrealized float64
	for i := range positions {
		p := &positions[i]
		usedMargin += p.InitialMargin
		if mp, ok := pricesCopy[strings.ToUpper(p.Symbol)]; ok && mp > 0 {
			p.MarkPrice = mp
			p.UnrealizedPnL = CalculateUnrealizedPnL(p.Side, p.EntryPrice, mp, p.Qty)
			p.LiveROEPct = CalculateROE(p.UnrealizedPnL, p.InitialMargin)
			unrealized += p.UnrealizedPnL
		}
	}

	var lockedOrderFunds float64
	for _, o := range orders {
		lockedOrderFunds += o.LockedMargin + o.ReservedFee
	}

	equity := acc.Balance + unrealized
	if equity < 0 {
		equity = 0
	}
	avail := acc.Balance - usedMargin - lockedOrderFunds
	if avail < 0 {
		avail = 0
	}
	var marginRatio float64
	if equity > 0 {
		marginRatio = (usedMargin / equity) * 100.0
	}
	remainingSec := int64(time.Until(acc.ExpiresAt).Seconds())
	if remainingSec < 0 || acc.Status != "active" {
		remainingSec = 0
	}

	stats := ComputeDemoStats(*acc, trades)

	return &model.DemoAccountSummary{
		Account:          *acc,
		Equity:           equity,
		AvailableMargin:  avail,
		UsedMargin:       usedMargin,
		LockedOrderFunds: lockedOrderFunds,
		UnrealizedPnL:    unrealized,
		MarginRatioPct:   marginRatio,
		RemainingSeconds: remainingSec,
		Positions:        positions,
		PendingOrders:    orders,
		Trades:           trades,
		Stats:            stats,
	}, nil
}

// CloseAccount ends an active demo account early and closes all open positions.
func (s *DemoService) CloseAccount(ctx context.Context, userID, accountID int64) (*model.DemoAccountSummary, error) {
	acc, err := s.repo.GetAccountByID(ctx, userID, accountID)
	if err != nil {
		return nil, err
	}
	if acc.Status == "active" {
		s.closeAllOpenPositions(ctx, acc, "demo_expired")
		_ = s.repo.UpdateAccountStatus(ctx, acc.ID, "closed", time.Now().UTC())
		s.removeAccountFromIndex(acc.ID)
	}
	return s.GetSummary(ctx, userID, accountID)
}

func (s *DemoService) getMarkPrice(symbol string) float64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastPrice[strings.ToUpper(strings.TrimSpace(symbol))]
}

// PlaceOrder validates and executes (market) or queues (limit/stop) a leveraged demo order.
func (s *DemoService) PlaceOrder(ctx context.Context, userID, accountID int64, req model.PlaceDemoOrderRequest) (*model.DemoOrder, *model.DemoPosition, error) {
	acc, err := s.repo.GetAccountByID(ctx, userID, accountID)
	if err != nil {
		return nil, nil, err
	}
	if acc.Status != "active" || time.Now().After(acc.ExpiresAt) {
		return nil, nil, errors.New("demo account is not active or has expired")
	}

	symbol := strings.ToUpper(strings.TrimSpace(req.Symbol))
	if symbol == "" {
		return nil, nil, errors.New("symbol is required")
	}
	side := strings.ToLower(strings.TrimSpace(req.Side))
	if side != "long" && side != "short" {
		return nil, nil, errors.New("side must be long or short")
	}
	orderType := strings.ToLower(strings.TrimSpace(req.OrderType))
	if orderType == "" {
		orderType = "market"
	}
	if orderType != "market" && orderType != "limit" && orderType != "stop_market" && orderType != "stop_limit" {
		return nil, nil, errors.New("order_type must be market, limit, stop_market, or stop_limit")
	}
	marginMode := strings.ToLower(strings.TrimSpace(req.MarginMode))
	if marginMode == "" {
		marginMode = "isolated"
	}
	if marginMode != "isolated" && marginMode != "cross" {
		return nil, nil, errors.New("margin_mode must be isolated or cross")
	}
	lev := req.Leverage
	if lev <= 0 {
		lev = 1
	}
	if lev > acc.MaxLeverage {
		return nil, nil, fmt.Errorf("leverage %dx exceeds account maximum of %dx", lev, acc.MaxLeverage)
	}
	if req.Qty <= 0 {
		return nil, nil, errors.New("qty must be greater than 0")
	}

	// Clean optional SL/TP pointers.
	sl := positivePtrOrNil(req.StopLoss)
	tp := positivePtrOrNil(req.TakeProfit)

	if orderType == "market" {
		// Live accounts strictly use the server's trusted latest price.
		// Replay accounts accept the current replay candle price.
		price := s.getMarkPrice(symbol)
		if acc.Mode == "replay" && req.ReplayPrice != nil && *req.ReplayPrice > 0 {
			price = *req.ReplayPrice
		}
		if price <= 0 {
			return nil, nil, fmt.Errorf("no live price available for %s yet; wait a moment or switch to replay mode", symbol)
		}
		if err := validateSLTP(side, price, sl, tp); err != nil {
			return nil, nil, err
		}

		initialMargin := CalculateInitialMargin(req.Qty, price, lev)
		openFee := CalculateFee(req.Qty, price, acc.TakerFeeRate)
		liqPrice := CalculateLiquidationPrice(side, marginMode, price, req.Qty, lev, acc.MaintMarginRate, acc.Balance)

		ord, pos, _, err := s.repo.OpenMarketPositionTx(ctx, acc.ID, &model.DemoOrder{
			Symbol:     symbol,
			Side:       side,
			OrderType:  "market",
			MarginMode: marginMode,
			Leverage:   lev,
			Qty:        req.Qty,
			StopLoss:   sl,
			TakeProfit: tp,
		}, &model.DemoPosition{
			Symbol:          symbol,
			Side:            side,
			MarginMode:      marginMode,
			Leverage:        lev,
			Qty:             req.Qty,
			EntryPrice:      price,
			InitialMargin:   initialMargin,
			MaintMarginRate: acc.MaintMarginRate,
			LiqPrice:        liqPrice,
			StopLoss:        sl,
			TakeProfit:      tp,
			OpenFee:         openFee,
		})
		if err != nil {
			return nil, nil, err
		}

		s.mu.Lock()
		s.accountUsers[acc.ID] = userID
		s.accountModes[acc.ID] = acc.Mode
		if acc.Mode == "live" {
			s.openPositions[symbol] = append(s.openPositions[symbol], *pos)
		}
		s.mu.Unlock()

		return ord, pos, nil
	}

	// Pending order validation (limit, stop_market, stop_limit).
	limitPrice := positivePtrOrNil(req.LimitPrice)
	stopPrice := positivePtrOrNil(req.StopPrice)
	var refPrice float64
	switch orderType {
	case "limit":
		if limitPrice == nil {
			return nil, nil, errors.New("limit_price is required for limit orders")
		}
		refPrice = *limitPrice
	case "stop_market":
		if stopPrice == nil {
			return nil, nil, errors.New("stop_price is required for stop_market orders")
		}
		refPrice = *stopPrice
	case "stop_limit":
		if stopPrice == nil || limitPrice == nil {
			return nil, nil, errors.New("stop_price and limit_price are required for stop_limit orders")
		}
		refPrice = *limitPrice
	}
	if err := validateSLTP(side, refPrice, sl, tp); err != nil {
		return nil, nil, err
	}

	lockedMargin := CalculateInitialMargin(req.Qty, refPrice, lev)
	feeRate := acc.MakerFeeRate
	if orderType == "stop_market" {
		feeRate = acc.TakerFeeRate
	}
	reservedFee := CalculateFee(req.Qty, refPrice, feeRate)

	ord, _, err := s.repo.CreatePendingOrderTx(ctx, acc.ID, &model.DemoOrder{
		Symbol:       symbol,
		Side:         side,
		OrderType:    orderType,
		MarginMode:   marginMode,
		Leverage:     lev,
		Qty:          req.Qty,
		LimitPrice:   limitPrice,
		StopPrice:    stopPrice,
		StopLoss:     sl,
		TakeProfit:   tp,
		LockedMargin: lockedMargin,
		ReservedFee:  reservedFee,
	})
	if err != nil {
		return nil, nil, err
	}

	s.mu.Lock()
	s.accountUsers[acc.ID] = userID
	s.accountModes[acc.ID] = acc.Mode
	if acc.Mode == "live" {
		s.pendingOrders[symbol] = append(s.pendingOrders[symbol], *ord)
	}
	s.mu.Unlock()

	return ord, nil, nil
}

// CancelOrder cancels a pending demo order and releases its reserved margin.
func (s *DemoService) CancelOrder(ctx context.Context, userID, accountID, orderID int64) (*model.DemoOrder, error) {
	if _, err := s.repo.GetAccountByID(ctx, userID, accountID); err != nil {
		return nil, err
	}
	canceled, _, err := s.repo.CancelOrderTx(ctx, accountID, orderID)
	if err != nil {
		return nil, err
	}
	s.removeOrderFromIndex(orderID)
	return canceled, nil
}

// ClosePosition closes all or a percentage of an open position.
func (s *DemoService) ClosePosition(ctx context.Context, userID, accountID, positionID int64, req model.CloseDemoPositionRequest) (*model.DemoPosition, *model.DemoTrade, error) {
	acc, err := s.repo.GetAccountByID(ctx, userID, accountID)
	if err != nil {
		return nil, nil, err
	}
	pos, err := s.repo.GetPositionByID(ctx, accountID, positionID)
	if err != nil {
		return nil, nil, err
	}
	if pos.Status != "open" {
		return nil, nil, errors.New("position is already closed")
	}

	closePct := req.ClosePct
	if closePct == 0 {
		closePct = 100
	}
	if closePct < 1 || closePct > 100 {
		return nil, nil, errors.New("close_pct must be between 1 and 100")
	}

	exitPrice := s.getMarkPrice(pos.Symbol)
	if acc.Mode == "replay" && req.ReplayPrice != nil && *req.ReplayPrice > 0 {
		exitPrice = *req.ReplayPrice
	}
	if exitPrice <= 0 {
		exitPrice = pos.EntryPrice
	}

	reason := "manual"
	if closePct < 99.99 {
		reason = "partial_close"
	}

	closedPos, trade, _, err := s.settlePosition(ctx, acc, *pos, exitPrice, closePct, reason, false)
	if err != nil {
		return nil, nil, err
	}
	return closedPos, trade, nil
}

// UpdatePositionSLTP updates stop-loss and/or take-profit on an open position.
func (s *DemoService) UpdatePositionSLTP(ctx context.Context, userID, accountID, positionID int64, req model.UpdateDemoPositionSLTPRequest) (*model.DemoPosition, error) {
	if _, err := s.repo.GetAccountByID(ctx, userID, accountID); err != nil {
		return nil, err
	}
	pos, err := s.repo.GetPositionByID(ctx, accountID, positionID)
	if err != nil {
		return nil, err
	}
	if pos.Status != "open" {
		return nil, errors.New("position is not open")
	}

	sl := positivePtrOrNil(req.StopLoss)
	tp := positivePtrOrNil(req.TakeProfit)
	ref := s.getMarkPrice(pos.Symbol)
	if ref <= 0 {
		ref = pos.EntryPrice
	}
	if err := validateSLTP(pos.Side, ref, sl, tp); err != nil {
		return nil, err
	}

	updated, err := s.repo.UpdatePositionSLTP(ctx, accountID, positionID, sl, tp)
	if err != nil {
		return nil, err
	}

	s.mu.Lock()
	sym := strings.ToUpper(updated.Symbol)
	for i := range s.openPositions[sym] {
		if s.openPositions[sym][i].ID == updated.ID {
			s.openPositions[sym][i] = *updated
			break
		}
	}
	s.mu.Unlock()

	return updated, nil
}

func (s *DemoService) settlePosition(ctx context.Context, acc *model.DemoAccount, pos model.DemoPosition, exitPrice, closePct float64, reason string, isLiquidation bool) (*model.DemoPosition, *model.DemoTrade, *model.DemoAccount, error) {
	fraction := closePct / 100.0
	if fraction <= 0 || fraction >= 0.9999 {
		fraction = 1.0
	}
	qtyToClose := pos.Qty * fraction
	marginClosed := pos.InitialMargin * fraction
	grossPnL := CalculateUnrealizedPnL(pos.Side, pos.EntryPrice, exitPrice, qtyToClose)
	closeFee := CalculateFee(qtyToClose, exitPrice, acc.TakerFeeRate)
	netPnL := grossPnL - closeFee
	roePct := CalculateROE(netPnL, marginClosed)

	updatedPos, trade, updatedAcc, err := s.repo.ClosePositionTx(ctx, pos.ID, exitPrice, closeFee, closePct, grossPnL, netPnL, roePct, reason, isLiquidation)
	if err != nil {
		return nil, nil, nil, err
	}

	s.mu.Lock()
	sym := strings.ToUpper(pos.Symbol)
	if updatedPos.Status == "open" {
		for i := range s.openPositions[sym] {
			if s.openPositions[sym][i].ID == updatedPos.ID {
				s.openPositions[sym][i] = *updatedPos
				break
			}
		}
	} else {
		s.removePositionLocked(sym, pos.ID)
	}
	s.mu.Unlock()

	return updatedPos, trade, updatedAcc, nil
}

// EvaluatePrice is called on every live Binance tick to check liquidations, SL/TP, and pending orders.
func (s *DemoService) EvaluatePrice(symbol string, low, high, closePrice float64) {
	if symbol == "" || closePrice <= 0 {
		return
	}
	if low <= 0 || low > closePrice {
		low = closePrice
	}
	if high <= 0 || high < closePrice {
		high = closePrice
	}
	sym := strings.ToUpper(strings.TrimSpace(symbol))

	s.mu.Lock()
	s.lastPrice[sym] = closePrice

	var toLiquidate, toSL, toTP []model.DemoPosition
	for _, p := range s.openPositions[sym] {
		if ShouldLiquidate(p, low, high) {
			toLiquidate = append(toLiquidate, p)
		} else if ShouldTriggerSL(p, low, high) {
			toSL = append(toSL, p)
		} else if ShouldTriggerTP(p, low, high) {
			toTP = append(toTP, p)
		}
	}

	type fillCandidate struct {
		order model.DemoOrder
		price float64
	}
	var toFill []fillCandidate
	for _, o := range s.pendingOrders[sym] {
		if ok, fp := ShouldFillPendingOrder(o, low, high); ok {
			toFill = append(toFill, fillCandidate{order: o, price: fp})
		}
	}

	// Remove triggered items from memory immediately to prevent duplicate firing across rapid ticks.
	for _, p := range toLiquidate {
		s.removePositionLocked(sym, p.ID)
	}
	for _, p := range toSL {
		s.removePositionLocked(sym, p.ID)
	}
	for _, p := range toTP {
		s.removePositionLocked(sym, p.ID)
	}
	for _, fc := range toFill {
		s.removeOrderLocked(sym, fc.order.ID)
	}
	notifier := s.notifier
	s.mu.Unlock()

	for _, p := range toLiquidate {
		go s.execAutoClose(p, p.LiqPrice, "liquidation", true, notifier)
	}
	for _, p := range toSL {
		go s.execAutoClose(p, *p.StopLoss, "stop_loss", false, notifier)
	}
	for _, p := range toTP {
		go s.execAutoClose(p, *p.TakeProfit, "take_profit", false, notifier)
	}
	for _, fc := range toFill {
		go s.execAutoFill(fc.order, fc.price, notifier)
	}
}

// StepReplay advances a replay-mode account for one candle bar so triggers execute server-side.
func (s *DemoService) StepReplay(ctx context.Context, userID, accountID int64, req model.ReplayStepRequest) (*model.ReplayStepResponse, error) {
	acc, err := s.repo.GetAccountByID(ctx, userID, accountID)
	if err != nil {
		return nil, err
	}
	if acc.Mode != "replay" {
		return nil, errors.New("replay stepping is only available on replay-mode demo accounts")
	}
	if acc.Status != "active" || time.Now().After(acc.ExpiresAt) {
		return nil, errors.New("demo account is not active or has expired")
	}

	sym := strings.ToUpper(strings.TrimSpace(req.Symbol))
	resp := &model.ReplayStepResponse{}

	positions, err := s.repo.ListOpenPositionsByAccount(ctx, acc.ID)
	if err != nil {
		return nil, err
	}
	for _, p := range positions {
		if strings.ToUpper(p.Symbol) != sym {
			continue
		}
		switch {
		case ShouldLiquidate(p, req.Low, req.High):
			if _, _, _, err := s.settlePosition(ctx, acc, p, p.LiqPrice, 100, "liquidation", true); err == nil {
				resp.TriggeredLiquidations++
			}
		case ShouldTriggerSL(p, req.Low, req.High):
			if _, _, _, err := s.settlePosition(ctx, acc, p, *p.StopLoss, 100, "stop_loss", false); err == nil {
				resp.TriggeredStops++
			}
		case ShouldTriggerTP(p, req.Low, req.High):
			if _, _, _, err := s.settlePosition(ctx, acc, p, *p.TakeProfit, 100, "take_profit", false); err == nil {
				resp.TriggeredTakes++
			}
		}
	}

	orders, err := s.repo.ListPendingOrdersByAccount(ctx, acc.ID)
	if err != nil {
		return nil, err
	}
	for _, o := range orders {
		if strings.ToUpper(o.Symbol) != sym {
			continue
		}
		if ok, fp := ShouldFillPendingOrder(o, req.Low, req.High); ok {
			feeRate := acc.MakerFeeRate
			if o.OrderType == "stop_market" {
				feeRate = acc.TakerFeeRate
			}
			openFee := CalculateFee(o.Qty, fp, feeRate)
			liqPrice := CalculateLiquidationPrice(o.Side, o.MarginMode, fp, o.Qty, o.Leverage, acc.MaintMarginRate, acc.Balance)
			if _, _, _, err := s.repo.FillPendingOrderTx(ctx, o.ID, fp, liqPrice, openFee); err == nil {
				resp.FilledOrders++
			}
		}
	}

	return resp, nil
}

func (s *DemoService) execAutoClose(pos model.DemoPosition, exitPrice float64, reason string, isLiq bool, notifier DemoEventNotifier) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	acc, err := s.repo.GetAccountByIDInternal(ctx, pos.AccountID)
	if err != nil {
		return
	}
	_, trade, _, err := s.settlePosition(ctx, acc, pos, exitPrice, 100, reason, isLiq)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("demo auto-close failed", slog.Int64("position_id", pos.ID), slog.String("reason", reason), slog.Any("error", err))
		}
		return
	}
	if notifier != nil {
		title := fmt.Sprintf("[DEMO %s] %s", pos.Symbol, strings.ReplaceAll(strings.ToUpper(reason), "_", " "))
		msg := fmt.Sprintf("%s %dx closed at %.4f (Net P&L: %.2f)", strings.ToUpper(pos.Side), pos.Leverage, exitPrice, trade.NetPnL)
		notifier(acc.UserID, "demo_update", title, msg, map[string]any{
			"account_id":  acc.ID,
			"position_id": pos.ID,
			"reason":      reason,
			"net_pnl":     trade.NetPnL,
			"exit_price":  exitPrice,
		})
	}
}

func (s *DemoService) execAutoFill(ord model.DemoOrder, fillPrice float64, notifier DemoEventNotifier) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	acc, err := s.repo.GetAccountByIDInternal(ctx, ord.AccountID)
	if err != nil || acc.Status != "active" {
		return
	}
	feeRate := acc.MakerFeeRate
	if ord.OrderType == "stop_market" {
		feeRate = acc.TakerFeeRate
	}
	openFee := CalculateFee(ord.Qty, fillPrice, feeRate)
	liqPrice := CalculateLiquidationPrice(ord.Side, ord.MarginMode, fillPrice, ord.Qty, ord.Leverage, acc.MaintMarginRate, acc.Balance)

	_, pos, _, err := s.repo.FillPendingOrderTx(ctx, ord.ID, fillPrice, liqPrice, openFee)
	if err != nil {
		if s.logger != nil {
			s.logger.Warn("demo pending order fill failed", slog.Int64("order_id", ord.ID), slog.Any("error", err))
		}
		return
	}

	s.mu.Lock()
	if acc.Mode == "live" {
		sym := strings.ToUpper(pos.Symbol)
		s.openPositions[sym] = append(s.openPositions[sym], *pos)
	}
	s.mu.Unlock()

	if notifier != nil {
		title := fmt.Sprintf("[DEMO %s] Order Filled", pos.Symbol)
		msg := fmt.Sprintf("%s %dx %s filled at %.4f", strings.ToUpper(pos.Side), pos.Leverage, ord.OrderType, fillPrice)
		notifier(acc.UserID, "demo_update", title, msg, map[string]any{
			"account_id":  acc.ID,
			"position_id": pos.ID,
			"order_id":    ord.ID,
			"fill_price":  fillPrice,
		})
	}
}

// ExpireDueAccounts expires all demo accounts past their 7-day window and settles open positions.
func (s *DemoService) ExpireDueAccounts(ctx context.Context) (int, error) {
	due, err := s.repo.ListDueExpiredAccounts(ctx, time.Now().UTC())
	if err != nil {
		return 0, err
	}
	for i := range due {
		acc := &due[i]
		s.closeAllOpenPositions(ctx, acc, "demo_expired")
		if err := s.repo.UpdateAccountStatus(ctx, acc.ID, "expired", time.Now().UTC()); err != nil {
			if s.logger != nil {
				s.logger.Warn("failed to expire demo account", slog.Int64("account_id", acc.ID), slog.Any("error", err))
			}
			continue
		}
		s.removeAccountFromIndex(acc.ID)

		s.mu.Lock()
		notifier := s.notifier
		s.mu.Unlock()
		if notifier != nil {
			notifier(acc.UserID, "demo_update", "Demo Account Expired",
				fmt.Sprintf("Your demo account %q has reached its time limit and all open positions were closed.", acc.Name),
				map[string]any{"account_id": acc.ID, "status": "expired"},
			)
		}
	}
	return len(due), nil
}

func (s *DemoService) closeAllOpenPositions(ctx context.Context, acc *model.DemoAccount, reason string) {
	positions, err := s.repo.ListOpenPositionsByAccount(ctx, acc.ID)
	if err != nil {
		return
	}
	for _, p := range positions {
		exit := s.getMarkPrice(p.Symbol)
		if exit <= 0 {
			exit = p.EntryPrice
		}
		_, _, _, _ = s.settlePosition(ctx, acc, p, exit, 100, reason, false)
	}
}

func (s *DemoService) removePositionLocked(sym string, posID int64) {
	list := s.openPositions[sym]
	filtered := list[:0]
	for _, p := range list {
		if p.ID != posID {
			filtered = append(filtered, p)
		}
	}
	if len(filtered) == 0 {
		delete(s.openPositions, sym)
	} else {
		s.openPositions[sym] = filtered
	}
}

func (s *DemoService) removeOrderLocked(sym string, orderID int64) {
	list := s.pendingOrders[sym]
	filtered := list[:0]
	for _, o := range list {
		if o.ID != orderID {
			filtered = append(filtered, o)
		}
	}
	if len(filtered) == 0 {
		delete(s.pendingOrders, sym)
	} else {
		s.pendingOrders[sym] = filtered
	}
}

func (s *DemoService) removeOrderFromIndex(orderID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for sym := range s.pendingOrders {
		s.removeOrderLocked(sym, orderID)
	}
}

func (s *DemoService) removeAccountFromIndex(accountID int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for sym, list := range s.openPositions {
		filtered := list[:0]
		for _, p := range list {
			if p.AccountID != accountID {
				filtered = append(filtered, p)
			}
		}
		if len(filtered) == 0 {
			delete(s.openPositions, sym)
		} else {
			s.openPositions[sym] = filtered
		}
	}
	for sym, list := range s.pendingOrders {
		filtered := list[:0]
		for _, o := range list {
			if o.AccountID != accountID {
				filtered = append(filtered, o)
			}
		}
		if len(filtered) == 0 {
			delete(s.pendingOrders, sym)
		} else {
			s.pendingOrders[sym] = filtered
		}
	}
}

func positivePtrOrNil(p *float64) *float64 {
	if p == nil || *p <= 0 {
		return nil
	}
	v := *p
	return &v
}

func validateSLTP(side string, refPrice float64, sl, tp *float64) error {
	if refPrice <= 0 {
		return nil
	}
	if side == "long" {
		if sl != nil && *sl >= refPrice {
			return fmt.Errorf("stop_loss (%.4f) must be below entry price (%.4f) for a long position", *sl, refPrice)
		}
		if tp != nil && *tp <= refPrice {
			return fmt.Errorf("take_profit (%.4f) must be above entry price (%.4f) for a long position", *tp, refPrice)
		}
	} else {
		if sl != nil && *sl <= refPrice {
			return fmt.Errorf("stop_loss (%.4f) must be above entry price (%.4f) for a short position", *sl, refPrice)
		}
		if tp != nil && *tp >= refPrice {
			return fmt.Errorf("take_profit (%.4f) must be below entry price (%.4f) for a short position", *tp, refPrice)
		}
	}
	return nil
}
