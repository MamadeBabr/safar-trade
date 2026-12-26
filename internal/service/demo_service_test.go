package service

import (
	"math"
	"testing"
	"time"

	"github.com/hossen/safar-trade/internal/model"
)

func almostEqual(a, b, tol float64) bool {
	return math.Abs(a-b) <= tol
}

func TestCalculateInitialMarginAndFee(t *testing.T) {
	margin := CalculateInitialMargin(0.5, 60000, 10)
	if !almostEqual(margin, 3000, 1e-6) {
		t.Fatalf("expected margin 3000, got %.6f", margin)
	}
	fee := CalculateFee(0.5, 60000, DefaultTakerFeeRate)
	if !almostEqual(fee, 15, 1e-6) {
		t.Fatalf("expected taker fee 15, got %.6f", fee)
	}
}

func TestCalculateLiquidationPrice_IsolatedAndCross(t *testing.T) {
	// Isolated 10x long at 50,000 with 0.5% MMR: 50000 * (1 - 0.1 + 0.005) = 45250
	liqLong := CalculateLiquidationPrice("long", "isolated", 50000, 1, 10, 0.005, 10000)
	if !almostEqual(liqLong, 45250, 1e-6) {
		t.Fatalf("expected isolated long liq 45250, got %.4f", liqLong)
	}

	// Isolated 10x short at 50,000 with 0.5% MMR: 50000 * (1 + 0.1 - 0.005) = 54750
	liqShort := CalculateLiquidationPrice("short", "isolated", 50000, 1, 10, 0.005, 10000)
	if !almostEqual(liqShort, 54750, 1e-6) {
		t.Fatalf("expected isolated short liq 54750, got %.4f", liqShort)
	}

	// Cross 10x long at 50,000 qty 1 with $10,000 balance, maint margin 250 -> buffer 9750 -> liq 40250
	crossLong := CalculateLiquidationPrice("long", "cross", 50000, 1, 10, 0.005, 10000)
	if !almostEqual(crossLong, 40250, 1e-6) {
		t.Fatalf("expected cross long liq 40250, got %.4f", crossLong)
	}
}

func TestTriggersAndPendingOrders(t *testing.T) {
	sl := 49000.0
	tp := 52000.0
	pos := model.DemoPosition{
		Side:       "long",
		LiqPrice:   45250,
		StopLoss:   &sl,
		TakeProfit: &tp,
	}
	if !ShouldLiquidate(pos, 45000, 48000) {
		t.Fatal("expected long liquidation when low <= liq_price")
	}
	if ShouldLiquidate(pos, 46000, 50000) {
		t.Fatal("did not expect liquidation above liq_price")
	}
	if !ShouldTriggerSL(pos, 48900, 50100) {
		t.Fatal("expected SL trigger")
	}
	if !ShouldTriggerTP(pos, 50100, 52100) {
		t.Fatal("expected TP trigger")
	}

	limit := 48500.0
	ord := model.DemoOrder{OrderType: "limit", Side: "long", LimitPrice: &limit}
	ok, fp := ShouldFillPendingOrder(ord, 48400, 49500)
	if !ok || !almostEqual(fp, 48500, 1e-6) {
		t.Fatalf("expected limit long fill at 48500, got ok=%v fp=%.2f", ok, fp)
	}
	if ok, _ := ShouldFillPendingOrder(ord, 48600, 49500); ok {
		t.Fatal("did not expect limit long fill above limit price")
	}

	stop := 51500.0
	stopOrd := model.DemoOrder{OrderType: "stop_market", Side: "long", StopPrice: &stop}
	ok, fp = ShouldFillPendingOrder(stopOrd, 50000, 51600)
	if !ok || !almostEqual(fp, 51500, 1e-6) {
		t.Fatalf("expected stop_market long fill at 51500, got ok=%v fp=%.2f", ok, fp)
	}
}

func TestValidateSLTP(t *testing.T) {
	badSL := 51000.0
	goodSL := 49000.0
	goodTP := 52000.0
	if err := validateSLTP("long", 50000, &badSL, &goodTP); err == nil {
		t.Fatal("expected error for long SL above entry")
	}
	if err := validateSLTP("long", 50000, &goodSL, &goodTP); err != nil {
		t.Fatalf("unexpected error for valid long SL/TP: %v", err)
	}
	if err := validateSLTP("short", 50000, &goodSL, &goodTP); err == nil {
		t.Fatal("expected error for short SL below entry")
	}
}

func TestComputeDemoStats(t *testing.T) {
	t0 := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	acc := model.DemoAccount{
		InitialBalance: 10000,
		Balance:        10800,
		TotalFees:      50,
		StartsAt:       t0,
	}
	trades := []model.DemoTrade{
		{NetPnL: 1000, HoldSeconds: 600, ClosedAt: t0.Add(10 * time.Minute), CloseReason: "take_profit"},
		{NetPnL: -550, HoldSeconds: 300, ClosedAt: t0.Add(20 * time.Minute), CloseReason: "stop_loss"},
		{NetPnL: 350, HoldSeconds: 900, ClosedAt: t0.Add(30 * time.Minute), CloseReason: "manual"},
	}
	stats := ComputeDemoStats(acc, trades)
	if stats.TotalTrades != 3 || stats.WinningTrades != 2 || stats.LosingTrades != 1 {
		t.Fatalf("unexpected trade counts: %+v", stats)
	}
	if !almostEqual(stats.WinRatePct, 66.6666, 0.01) {
		t.Fatalf("expected win rate ~66.67%%, got %.2f", stats.WinRatePct)
	}
	// Peak 11000 -> trough 10450 -> DD = 550 / 11000 = 5%
	if !almostEqual(stats.MaxDrawdownPct, 5.0, 0.01) {
		t.Fatalf("expected max drawdown 5.0%%, got %.2f", stats.MaxDrawdownPct)
	}
	// Gross win 1350 / gross loss 550 = 2.4545
	if !almostEqual(stats.ProfitFactor, 1350.0/550.0, 0.01) {
		t.Fatalf("expected profit factor ~2.45, got %.2f", stats.ProfitFactor)
	}
	if len(stats.EquityCurve) != 4 {
		t.Fatalf("expected 4 equity points, got %d", len(stats.EquityCurve))
	}
}
