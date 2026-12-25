package analysis

import (
	"math"
	"strings"
)

// Bar represents a single OHLCV candlestick bar.
type Bar struct {
	Time   int64
	Open   float64
	High   float64
	Low    float64
	Close  float64
	Volume float64
}

// MACDSummary holds the latest JSON-safe MACD values.
type MACDSummary struct {
	MACD      *float64 `json:"macd"`
	Signal    *float64 `json:"signal"`
	Histogram *float64 `json:"histogram"`
}

// BollingerSummary holds the latest JSON-safe Bollinger Bands values.
type BollingerSummary struct {
	Upper  *float64 `json:"upper"`
	Middle *float64 `json:"middle"`
	Lower  *float64 `json:"lower"`
}

// IndicatorSummary holds the latest JSON-safe value for each requested indicator.
type IndicatorSummary struct {
	SMA20 *float64          `json:"sma20,omitempty"`
	EMA20 *float64          `json:"ema20,omitempty"`
	RSI14 *float64          `json:"rsi14,omitempty"`
	MACD  *MACDSummary      `json:"macd,omitempty"`
	BB    *BollingerSummary `json:"bb,omitempty"`
	ATR14 *float64          `json:"atr14,omitempty"`
	VWAP  *float64          `json:"vwap,omitempty"`
	OBV   *float64          `json:"obv,omitempty"`
}

func nanSlice(n int) []float64 {
	out := make([]float64, n)
	nan := math.NaN()
	for i := range out {
		out[i] = nan
	}
	return out
}

func finitePtr(v float64) *float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	c := v
	return &c
}

func lastFinite(series []float64) *float64 {
	for i := len(series) - 1; i >= 0; i-- {
		if p := finitePtr(series[i]); p != nil {
			return p
		}
	}
	return nil
}

// SMA computes the Simple Moving Average over closes for the given period.
// Indices before period-1 are math.NaN().
func SMA(closes []float64, period int) []float64 {
	n := len(closes)
	if n == 0 {
		return nil
	}
	out := nanSlice(n)
	if period <= 0 || period > n {
		return out
	}

	var sum float64
	for i := 0; i < n; i++ {
		sum += closes[i]
		if i >= period {
			sum -= closes[i-period]
		}
		if i >= period-1 {
			out[i] = sum / float64(period)
		}
	}
	return out
}

// EMA computes the Exponential Moving Average seeded with the SMA of the first period values.
// Indices before period-1 are math.NaN().
func EMA(closes []float64, period int) []float64 {
	n := len(closes)
	if n == 0 {
		return nil
	}
	out := nanSlice(n)
	if period <= 0 || period > n {
		return out
	}

	var sum float64
	for i := 0; i < period; i++ {
		sum += closes[i]
	}
	out[period-1] = sum / float64(period)

	k := 2.0 / float64(period+1)
	for i := period; i < n; i++ {
		out[i] = (closes[i]-out[i-1])*k + out[i-1]
	}
	return out
}

func rsiFromAvg(avgGain, avgLoss float64) float64 {
	if avgLoss == 0 && avgGain == 0 {
		return 50
	}
	if avgLoss == 0 {
		return 100
	}
	if avgGain == 0 {
		return 0
	}
	rs := avgGain / avgLoss
	return 100 - (100 / (1 + rs))
}

// RSI computes the Relative Strength Index using Wilder smoothing (standard period: 14).
// Indices before period are math.NaN().
func RSI(closes []float64, period int) []float64 {
	n := len(closes)
	if n == 0 {
		return nil
	}
	out := nanSlice(n)
	if period <= 0 || n <= period {
		return out
	}

	var gainSum, lossSum float64
	for i := 1; i <= period; i++ {
		diff := closes[i] - closes[i-1]
		if diff > 0 {
			gainSum += diff
		} else {
			lossSum -= diff
		}
	}

	avgGain := gainSum / float64(period)
	avgLoss := lossSum / float64(period)
	out[period] = rsiFromAvg(avgGain, avgLoss)

	p := float64(period)
	for i := period + 1; i < n; i++ {
		diff := closes[i] - closes[i-1]
		var gain, loss float64
		if diff > 0 {
			gain = diff
		} else {
			loss = -diff
		}
		avgGain = (avgGain*(p-1) + gain) / p
		avgLoss = (avgLoss*(p-1) + loss) / p
		out[i] = rsiFromAvg(avgGain, avgLoss)
	}
	return out
}

// MACD computes the Moving Average Convergence Divergence (standard: 12, 26, 9).
func MACD(closes []float64, fast, slow, signal int) (macdLine, signalLine, histogram []float64) {
	n := len(closes)
	if n == 0 {
		return nil, nil, nil
	}
	macdLine = nanSlice(n)
	signalLine = nanSlice(n)
	histogram = nanSlice(n)

	if fast <= 0 || slow <= 0 || signal <= 0 || fast >= slow || slow > n {
		return macdLine, signalLine, histogram
	}

	fastEMA := EMA(closes, fast)
	slowEMA := EMA(closes, slow)

	start := slow - 1
	for i := start; i < n; i++ {
		if !math.IsNaN(fastEMA[i]) && !math.IsNaN(slowEMA[i]) {
			macdLine[i] = fastEMA[i] - slowEMA[i]
		}
	}

	sigEMA := EMA(macdLine[start:], signal)
	for i, v := range sigEMA {
		idx := start + i
		signalLine[idx] = v
		if !math.IsNaN(macdLine[idx]) && !math.IsNaN(v) {
			histogram[idx] = macdLine[idx] - v
		}
	}
	return macdLine, signalLine, histogram
}

// BollingerBands computes Bollinger Bands using population standard deviation (standard: 20, 2.0).
func BollingerBands(closes []float64, period int, stdDev float64) (upper, middle, lower []float64) {
	n := len(closes)
	if n == 0 {
		return nil, nil, nil
	}
	upper = nanSlice(n)
	middle = SMA(closes, period)
	lower = nanSlice(n)

	if period <= 0 || period > n {
		return upper, middle, lower
	}

	for i := period - 1; i < n; i++ {
		mean := middle[i]
		var sumSq float64
		for j := i - period + 1; j <= i; j++ {
			d := closes[j] - mean
			sumSq += d * d
		}
		sd := math.Sqrt(sumSq / float64(period))
		upper[i] = mean + stdDev*sd
		lower[i] = mean - stdDev*sd
	}
	return upper, middle, lower
}

// ATR computes the Average True Range using Wilder smoothing (standard period: 14).
// Indices before period-1 are math.NaN().
func ATR(bars []Bar, period int) []float64 {
	n := len(bars)
	if n == 0 {
		return nil
	}
	out := nanSlice(n)
	if period <= 0 || period > n {
		return out
	}

	tr := make([]float64, n)
	tr[0] = bars[0].High - bars[0].Low
	for i := 1; i < n; i++ {
		hl := bars[i].High - bars[i].Low
		hc := math.Abs(bars[i].High - bars[i-1].Close)
		lc := math.Abs(bars[i].Low - bars[i-1].Close)
		tr[i] = math.Max(hl, math.Max(hc, lc))
	}

	var sum float64
	for i := 0; i < period; i++ {
		sum += tr[i]
	}
	out[period-1] = sum / float64(period)

	p := float64(period)
	for i := period; i < n; i++ {
		out[i] = (out[i-1]*(p-1) + tr[i]) / p
	}
	return out
}

// VWAP computes the cumulative Volume Weighted Average Price using typical price (H+L+C)/3.
// Bars while cumulative volume is 0 are math.NaN().
func VWAP(bars []Bar) []float64 {
	n := len(bars)
	if n == 0 {
		return nil
	}
	out := nanSlice(n)

	var cumPV, cumVol float64
	for i, b := range bars {
		typical := (b.High + b.Low + b.Close) / 3.0
		cumPV += typical * b.Volume
		cumVol += b.Volume
		if cumVol > 0 {
			out[i] = cumPV / cumVol
		}
	}
	return out
}

// OBV computes the On-Balance Volume series.
func OBV(bars []Bar) []float64 {
	n := len(bars)
	if n == 0 {
		return nil
	}
	out := make([]float64, n)
	out[0] = 0
	for i := 1; i < n; i++ {
		switch {
		case bars[i].Close > bars[i-1].Close:
			out[i] = out[i-1] + bars[i].Volume
		case bars[i].Close < bars[i-1].Close:
			out[i] = out[i-1] - bars[i].Volume
		default:
			out[i] = out[i-1]
		}
	}
	return out
}

// ComputeSummary calculates the latest non-NaN value for each requested indicator
// (or all 8 if requested is empty). All returned values are JSON-safe pointers.
func ComputeSummary(bars []Bar, requested []string) IndicatorSummary {
	var summary IndicatorSummary
	if len(bars) == 0 {
		return summary
	}

	wantAll := len(requested) == 0
	want := make(map[string]bool, len(requested))
	for _, r := range requested {
		key := strings.ToLower(strings.TrimSpace(r))
		if key == "" {
			continue
		}
		if key == "bollinger" {
			key = "bb"
		}
		want[key] = true
	}

	closes := make([]float64, len(bars))
	for i, b := range bars {
		closes[i] = b.Close
	}

	if wantAll || want["sma"] || want["sma20"] {
		summary.SMA20 = lastFinite(SMA(closes, 20))
	}
	if wantAll || want["ema"] || want["ema20"] {
		summary.EMA20 = lastFinite(EMA(closes, 20))
	}
	if wantAll || want["rsi"] || want["rsi14"] {
		summary.RSI14 = lastFinite(RSI(closes, 14))
	}
	if wantAll || want["macd"] {
		m, s, h := MACD(closes, 12, 26, 9)
		summary.MACD = &MACDSummary{
			MACD:      lastFinite(m),
			Signal:    lastFinite(s),
			Histogram: lastFinite(h),
		}
	}
	if wantAll || want["bb"] {
		u, mid, l := BollingerBands(closes, 20, 2.0)
		summary.BB = &BollingerSummary{
			Upper:  lastFinite(u),
			Middle: lastFinite(mid),
			Lower:  lastFinite(l),
		}
	}
	if wantAll || want["atr"] || want["atr14"] {
		summary.ATR14 = lastFinite(ATR(bars, 14))
	}
	if wantAll || want["vwap"] {
		summary.VWAP = lastFinite(VWAP(bars))
	}
	if wantAll || want["obv"] {
		summary.OBV = lastFinite(OBV(bars))
	}

	return summary
}
