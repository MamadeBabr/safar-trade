package analysis

import (
	"encoding/json"
	"math"
	"testing"
)

func almostEqual(a, b, tol float64) bool {
	if math.IsNaN(a) && math.IsNaN(b) {
		return true
	}
	return math.Abs(a-b) <= tol
}

func makeBars(closes []float64) []Bar {
	bars := make([]Bar, len(closes))
	for i, c := range closes {
		bars[i] = Bar{
			Time:   int64(1700000000000 + i*60000),
			Open:   c - 0.5,
			High:   c + 1.0,
			Low:    c - 1.0,
			Close:  c,
			Volume: 100.0 + float64(i),
		}
	}
	return bars
}

func TestSMA(t *testing.T) {
	if got := SMA(nil, 3); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	closes := []float64{1, 2, 3, 4, 5}
	got := SMA(closes, 3)
	want := []float64{math.NaN(), math.NaN(), 2, 3, 4}
	for i := range want {
		if !almostEqual(got[i], want[i], 1e-9) {
			t.Errorf("SMA[%d] = %v, want %v", i, got[i], want[i])
		}
	}

	tooShort := SMA(closes, 10)
	for i, v := range tooShort {
		if !math.IsNaN(v) {
			t.Errorf("expected NaN at %d when period > len, got %v", i, v)
		}
	}
}

func TestEMA(t *testing.T) {
	if got := EMA(nil, 3); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	closes := []float64{1, 2, 3, 4, 5}
	got := EMA(closes, 3)
	// Seed at index 2 = SMA(1,2,3) = 2.0, k = 2/(3+1) = 0.5
	// index 3 = (4-2)*0.5 + 2 = 3.0
	// index 4 = (5-3)*0.5 + 3 = 4.0
	want := []float64{math.NaN(), math.NaN(), 2, 3, 4}
	for i := range want {
		if !almostEqual(got[i], want[i], 1e-9) {
			t.Errorf("EMA[%d] = %v, want %v", i, got[i], want[i])
		}
	}

	tooShort := EMA(closes, 10)
	for i, v := range tooShort {
		if !math.IsNaN(v) {
			t.Errorf("expected NaN at %d when period > len, got %v", i, v)
		}
	}
}

func TestRSI(t *testing.T) {
	if got := RSI(nil, 14); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	// Strictly increasing prices -> RSI should be 100 after warmup
	up := make([]float64, 20)
	for i := range up {
		up[i] = float64(100 + i)
	}
	gotUp := RSI(up, 14)
	for i := 0; i < 14; i++ {
		if !math.IsNaN(gotUp[i]) {
			t.Errorf("expected NaN at %d, got %v", i, gotUp[i])
		}
	}
	if !almostEqual(gotUp[19], 100, 1e-9) {
		t.Errorf("expected RSI 100 for strictly rising prices, got %v", gotUp[19])
	}

	// Constant prices -> RSI should be 50 (neutral)
	flat := make([]float64, 20)
	for i := range flat {
		flat[i] = 50
	}
	gotFlat := RSI(flat, 14)
	if !almostEqual(gotFlat[19], 50, 1e-9) {
		t.Errorf("expected RSI 50 for constant prices, got %v", gotFlat[19])
	}

	// Strictly decreasing prices -> RSI should be 0
	down := make([]float64, 20)
	for i := range down {
		down[i] = float64(100 - i)
	}
	gotDown := RSI(down, 14)
	if !almostEqual(gotDown[19], 0, 1e-9) {
		t.Errorf("expected RSI 0 for strictly falling prices, got %v", gotDown[19])
	}

	// Period >= length -> all NaN
	short := RSI([]float64{1, 2, 3}, 14)
	for i, v := range short {
		if !math.IsNaN(v) {
			t.Errorf("expected NaN at %d when len <= period, got %v", i, v)
		}
	}
}

func TestMACD(t *testing.T) {
	if m, s, h := MACD(nil, 12, 26, 9); m != nil || s != nil || h != nil {
		t.Fatalf("expected nil slices for empty input")
	}

	// Constant prices -> MACD, Signal, Histogram all 0 after warmup
	flat := make([]float64, 50)
	for i := range flat {
		flat[i] = 100
	}
	m, s, h := MACD(flat, 12, 26, 9)
	for i := 0; i < 25; i++ {
		if !math.IsNaN(m[i]) {
			t.Errorf("expected NaN macdLine[%d], got %v", i, m[i])
		}
	}
	if !almostEqual(m[49], 0, 1e-9) || !almostEqual(s[49], 0, 1e-9) || !almostEqual(h[49], 0, 1e-9) {
		t.Errorf("expected 0 MACD for constant prices, got m=%v s=%v h=%v", m[49], s[49], h[49])
	}

	// Short slice -> all NaN
	ms, ss, hs := MACD([]float64{1, 2, 3}, 12, 26, 9)
	for i := range ms {
		if !math.IsNaN(ms[i]) || !math.IsNaN(ss[i]) || !math.IsNaN(hs[i]) {
			t.Errorf("expected all NaN at %d", i)
		}
	}
}

func TestBollingerBands(t *testing.T) {
	if u, m, l := BollingerBands(nil, 20, 2); u != nil || m != nil || l != nil {
		t.Fatalf("expected nil slices for empty input")
	}

	// Constant prices -> upper == middle == lower
	flat := make([]float64, 25)
	for i := range flat {
		flat[i] = 42
	}
	u, m, l := BollingerBands(flat, 20, 2.0)
	if !almostEqual(u[24], 42, 1e-9) || !almostEqual(m[24], 42, 1e-9) || !almostEqual(l[24], 42, 1e-9) {
		t.Errorf("expected flat bands at 42, got u=%v m=%v l=%v", u[24], m[24], l[24])
	}

	// Known variance: [1, 2, 3, 4], mean=2.5, variance=1.25, std=sqrt(1.25)
	closes := []float64{1, 2, 3, 4}
	u, m, l = BollingerBands(closes, 4, 2.0)
	sd := math.Sqrt(1.25)
	if !almostEqual(m[3], 2.5, 1e-9) || !almostEqual(u[3], 2.5+2*sd, 1e-9) || !almostEqual(l[3], 2.5-2*sd, 1e-9) {
		t.Errorf("unexpected BB: u=%v m=%v l=%v", u[3], m[3], l[3])
	}
}

func TestATR(t *testing.T) {
	if got := ATR(nil, 14); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	// Constant bars with High-Low = 2.0 -> ATR should be 2.0
	bars := make([]Bar, 20)
	for i := range bars {
		bars[i] = Bar{Time: int64(i), Open: 100, High: 101, Low: 99, Close: 100, Volume: 10}
	}
	got := ATR(bars, 14)
	for i := 0; i < 13; i++ {
		if !math.IsNaN(got[i]) {
			t.Errorf("expected NaN at %d, got %v", i, got[i])
		}
	}
	if !almostEqual(got[13], 2.0, 1e-9) || !almostEqual(got[19], 2.0, 1e-9) {
		t.Errorf("expected ATR 2.0, got [13]=%v [19]=%v", got[13], got[19])
	}
}

func TestVWAP(t *testing.T) {
	if got := VWAP(nil); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	bars := []Bar{
		{High: 12, Low: 9, Close: 12, Volume: 10},  // tp = 11, pv = 110, vol = 10 -> 11
		{High: 15, Low: 12, Close: 15, Volume: 20}, // tp = 14, pv = 280, total = 390/30 = 13
	}
	got := VWAP(bars)
	if !almostEqual(got[0], 11.0, 1e-9) || !almostEqual(got[1], 13.0, 1e-9) {
		t.Errorf("unexpected VWAP: %v", got)
	}

	zeroVol := VWAP([]Bar{{High: 10, Low: 9, Close: 9.5, Volume: 0}})
	if !math.IsNaN(zeroVol[0]) {
		t.Errorf("expected NaN for zero volume, got %v", zeroVol[0])
	}
}

func TestOBV(t *testing.T) {
	if got := OBV(nil); got != nil {
		t.Fatalf("expected nil for empty input, got %v", got)
	}

	bars := []Bar{
		{Close: 10, Volume: 100},
		{Close: 12, Volume: 200}, // up: +200
		{Close: 12, Volume: 150}, // flat: +0
		{Close: 11, Volume: 50},  // down: -50 -> 150
	}
	got := OBV(bars)
	want := []float64{0, 200, 200, 150}
	for i := range want {
		if !almostEqual(got[i], want[i], 1e-9) {
			t.Errorf("OBV[%d] = %v, want %v", i, got[i], want[i])
		}
	}
}

func TestComputeSummary(t *testing.T) {
	// Empty bars
	empty := ComputeSummary(nil, nil)
	if _, err := json.Marshal(empty); err != nil {
		t.Fatalf("json.Marshal(empty) failed: %v", err)
	}

	// Short bars (< 26) -> MACD/BB/SMA20 may be nil, but json.Marshal must succeed
	shortCloses := []float64{10, 11, 12, 13, 14}
	shortSummary := ComputeSummary(makeBars(shortCloses), nil)
	if shortSummary.SMA20 != nil {
		t.Errorf("expected nil SMA20 for 5 bars, got %v", *shortSummary.SMA20)
	}
	if _, err := json.Marshal(shortSummary); err != nil {
		t.Fatalf("json.Marshal(shortSummary) failed: %v", err)
	}

	// Full bars (60) -> all indicators populated
	closes := make([]float64, 60)
	for i := range closes {
		closes[i] = 100 + float64(i)*0.5 + math.Sin(float64(i))
	}
	all := ComputeSummary(makeBars(closes), nil)
	if all.SMA20 == nil || all.EMA20 == nil || all.RSI14 == nil || all.ATR14 == nil || all.VWAP == nil || all.OBV == nil {
		t.Fatalf("expected all scalar indicators to be populated, got %+v", all)
	}
	if all.MACD == nil || all.MACD.MACD == nil || all.MACD.Signal == nil || all.MACD.Histogram == nil {
		t.Fatalf("expected all MACD fields to be populated, got %+v", all.MACD)
	}
	if all.BB == nil || all.BB.Upper == nil || all.BB.Middle == nil || all.BB.Lower == nil {
		t.Fatalf("expected all BB fields to be populated, got %+v", all.BB)
	}
	if _, err := json.Marshal(all); err != nil {
		t.Fatalf("json.Marshal(all) failed: %v", err)
	}

	// Selective request
	onlyRSI := ComputeSummary(makeBars(closes), []string{"rsi", "macd"})
	if onlyRSI.RSI14 == nil || onlyRSI.MACD == nil {
		t.Fatalf("expected RSI and MACD to be populated")
	}
	if onlyRSI.SMA20 != nil || onlyRSI.EMA20 != nil || onlyRSI.BB != nil || onlyRSI.ATR14 != nil || onlyRSI.VWAP != nil || onlyRSI.OBV != nil {
		t.Fatalf("expected unrequested indicators to be nil, got %+v", onlyRSI)
	}
}
