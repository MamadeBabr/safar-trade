package service

import (
	"math"
	"sort"

	"github.com/hossen/safar-trade/internal/model"
)

const (
	DefaultMakerFeeRate    = 0.0002 // 0.02%
	DefaultTakerFeeRate    = 0.0005 // 0.05%
	DefaultMaintMarginRate = 0.005  // 0.5%
	MaxDemoDurationHours   = 168    // 7 days
	MaxDemoLeverage        = 100
)

// CalculateInitialMargin computes the collateral required for a leveraged position.
func CalculateInitialMargin(qty, price float64, leverage int) float64 {
	if qty <= 0 || price <= 0 || leverage <= 0 {
		return 0
	}
	return (qty * price) / float64(leverage)
}

// CalculateFee returns the trading fee for a given notional size and fee rate.
func CalculateFee(qty, price, feeRate float64) float64 {
	if qty <= 0 || price <= 0 || feeRate <= 0 {
		return 0
	}
	return qty * price * feeRate
}

// CalculateLiquidationPrice estimates the isolated or cross liquidation price.
// For isolated mode, only the position margin backs the trade.
// For cross mode, accountBalance is used as collateral backing the trade.
func CalculateLiquidationPrice(side, marginMode string, entryPrice, qty float64, leverage int, maintMarginRate, accountBalance float64) float64 {
	if entryPrice <= 0 || qty <= 0 || leverage <= 0 {
		return 0
	}
	invLev := 1.0 / float64(leverage)
	if marginMode == "cross" && accountBalance > 0 {
		notional := qty * entryPrice
		maintMargin := notional * maintMarginRate
		// Cross long: (entry - liq)*qty = balance - maintMargin
		// Cross short: (liq - entry)*qty = balance - maintMargin
		buffer := (accountBalance - maintMargin) / qty
		if buffer < 0 {
			buffer = 0
		}
		if side == "long" {
			liq := entryPrice - buffer
			if liq < 0 {
				return 0
			}
			return liq
		}
		return entryPrice + buffer
	}

	// Isolated margin formula.
	if side == "long" {
		liq := entryPrice * (1.0 - invLev + maintMarginRate)
		if liq < 0 {
			return 0
		}
		return liq
	}
	liq := entryPrice * (1.0 + invLev - maintMarginRate)
	if liq < 0 {
		return 0
	}
	return liq
}

// CalculateUnrealizedPnL computes unrealized profit/loss at markPrice.
func CalculateUnrealizedPnL(side string, entryPrice, markPrice, qty float64) float64 {
	if qty <= 0 || entryPrice <= 0 || markPrice <= 0 {
		return 0
	}
	if side == "long" {
		return (markPrice - entryPrice) * qty
	}
	return (entryPrice - markPrice) * qty
}

// CalculateROE computes Return on Equity (%) against initial margin.
func CalculateROE(pnl, initialMargin float64) float64 {
	if initialMargin <= 0 {
		return 0
	}
	return (pnl / initialMargin) * 100.0
}

// ShouldLiquidate checks whether a candle range [low, high] crossed the liquidation price.
func ShouldLiquidate(pos model.DemoPosition, low, high float64) bool {
	if pos.LiqPrice <= 0 {
		return false
	}
	if pos.Side == "long" {
		return low <= pos.LiqPrice
	}
	return high >= pos.LiqPrice
}

// ShouldTriggerSL checks whether stop-loss triggered within [low, high].
func ShouldTriggerSL(pos model.DemoPosition, low, high float64) bool {
	if pos.StopLoss == nil || *pos.StopLoss <= 0 {
		return false
	}
	if pos.Side == "long" {
		return low <= *pos.StopLoss
	}
	return high >= *pos.StopLoss
}

// ShouldTriggerTP checks whether take-profit triggered within [low, high].
func ShouldTriggerTP(pos model.DemoPosition, low, high float64) bool {
	if pos.TakeProfit == nil || *pos.TakeProfit <= 0 {
		return false
	}
	if pos.Side == "long" {
		return high >= *pos.TakeProfit
	}
	return low <= *pos.TakeProfit
}

// ShouldFillPendingOrder checks whether a pending order should trigger on [low, high].
// Returns (shouldFill, fillPrice).
func ShouldFillPendingOrder(ord model.DemoOrder, low, high float64) (bool, float64) {
	switch ord.OrderType {
	case "limit":
		if ord.LimitPrice == nil || *ord.LimitPrice <= 0 {
			return false, 0
		}
		if ord.Side == "long" && low <= *ord.LimitPrice {
			return true, *ord.LimitPrice
		}
		if ord.Side == "short" && high >= *ord.LimitPrice {
			return true, *ord.LimitPrice
		}
	case "stop_market":
		if ord.StopPrice == nil || *ord.StopPrice <= 0 {
			return false, 0
		}
		if ord.Side == "long" && high >= *ord.StopPrice {
			return true, *ord.StopPrice
		}
		if ord.Side == "short" && low <= *ord.StopPrice {
			return true, *ord.StopPrice
		}
	case "stop_limit":
		if ord.StopPrice == nil || ord.LimitPrice == nil || *ord.StopPrice <= 0 || *ord.LimitPrice <= 0 {
			return false, 0
		}
		if ord.Side == "long" && high >= *ord.StopPrice && low <= *ord.LimitPrice {
			return true, *ord.LimitPrice
		}
		if ord.Side == "short" && low <= *ord.StopPrice && high >= *ord.LimitPrice {
			return true, *ord.LimitPrice
		}
	}
	return false, 0
}

// ComputeDemoStats calculates performance analytics and an equity curve from closed trades.
func ComputeDemoStats(account model.DemoAccount, trades []model.DemoTrade) model.DemoAccountStats {
	stats := model.DemoAccountStats{
		TotalFees: account.TotalFees,
		EquityCurve: []model.EquityPoint{
			{Time: account.StartsAt, Equity: account.InitialBalance},
		},
	}

	if account.InitialBalance > 0 {
		stats.ReturnPct = ((account.Balance - account.InitialBalance) / account.InitialBalance) * 100.0
	}

	if len(trades) == 0 {
		return stats
	}

	// Sort chronologically to build an accurate equity curve and drawdown.
	ordered := make([]model.DemoTrade, len(trades))
	copy(ordered, trades)
	sort.Slice(ordered, func(i, j int) bool {
		return ordered[i].ClosedAt.Before(ordered[j].ClosedAt)
	})

	runningEquity := account.InitialBalance
	peakEquity := runningEquity
	var grossWin, grossLoss float64
	var totalHold int64

	for i, t := range ordered {
		stats.TotalTrades++
		stats.TotalNetPnL += t.NetPnL
		totalHold += t.HoldSeconds

		if t.CloseReason == "liquidation" {
			stats.Liquidations++
		}
		if t.NetPnL > 0 {
			stats.WinningTrades++
			grossWin += t.NetPnL
		} else if t.NetPnL < 0 {
			stats.LosingTrades++
			grossLoss += math.Abs(t.NetPnL)
		}

		if i == 0 || t.NetPnL > stats.BestTradePnL {
			stats.BestTradePnL = t.NetPnL
		}
		if i == 0 || t.NetPnL < stats.WorstTradePnL {
			stats.WorstTradePnL = t.NetPnL
		}

		runningEquity += t.NetPnL
		if runningEquity < 0 {
			runningEquity = 0
		}
		if runningEquity > peakEquity {
			peakEquity = runningEquity
		}
		if peakEquity > 0 {
			dd := ((peakEquity - runningEquity) / peakEquity) * 100.0
			if dd > stats.MaxDrawdownPct {
				stats.MaxDrawdownPct = dd
			}
		}

		stats.EquityCurve = append(stats.EquityCurve, model.EquityPoint{
			Time:   t.ClosedAt,
			Equity: runningEquity,
		})
	}

	stats.WinRatePct = (float64(stats.WinningTrades) / float64(stats.TotalTrades)) * 100.0
	stats.AvgHoldSeconds = float64(totalHold) / float64(stats.TotalTrades)
	if grossLoss > 0 {
		stats.ProfitFactor = grossWin / grossLoss
	} else if grossWin > 0 {
		stats.ProfitFactor = 999.99 // infinite / all winners capped cleanly for JSON
	}

	return stats
}
