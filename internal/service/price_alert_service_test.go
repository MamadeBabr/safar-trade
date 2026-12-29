package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/hossen/safar-trade/internal/analysis"
	"github.com/hossen/safar-trade/internal/chartclient"
	"github.com/hossen/safar-trade/internal/model"
	tfCandle "github.com/hossen/safar-trade/internal/processing/candle"
)

func floatPtr(v float64) *float64 { return &v }

func TestIsCrossed(t *testing.T) {
	tests := []struct {
		name      string
		cond      string
		prev      float64
		curr      float64
		target    float64
		wantCross bool
	}{
		{"cross up triggers cross", "cross", 49900, 50050, 50000, true},
		{"cross down triggers cross", "cross", 50100, 49950, 50000, true},
		{"exact touch up triggers above", "above", 49900, 50000, 50000, true},
		{"move down does not trigger above", "above", 50100, 49900, 50000, false},
		{"move down triggers below", "below", 50100, 49900, 50000, true},
		{"move up does not trigger below", "below", 49900, 50100, 50000, false},
		{"staying above does not re-trigger", "above", 50100, 50200, 50000, false},
		{"no baseline prev=0 does not trigger", "cross", 0, 50000, 50000, false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := isCrossed(tc.cond, tc.prev, tc.curr, tc.target)
			if got != tc.wantCross {
				t.Fatalf("isCrossed(%q, %v, %v, %v) = %v, want %v", tc.cond, tc.prev, tc.curr, tc.target, got, tc.wantCross)
			}
		})
	}
}

func TestNormalizeAndValidateCreate(t *testing.T) {
	t.Run("legacy simple price alert", func(t *testing.T) {
		a, err := normalizeAndValidateCreate(1, model.CreatePriceAlertRequest{
			Symbol:      "btcusdt",
			TargetPrice: 50000,
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if a.Symbol != "BTCUSDT" || a.Condition != "cross" || a.IsCompound() {
			t.Fatalf("unexpected alert: %+v", a)
		}
	})

	t.Run("compound alert with chart_config defaults", func(t *testing.T) {
		a, err := normalizeAndValidateCreate(1, model.CreatePriceAlertRequest{
			Symbol:    "btcusdt",
			Timeframe: "1h",
			Conditions: []model.AlertCondition{
				{Left: model.AlertOperand{Type: "ema"}, Op: ">", Right: model.AlertOperand{Type: "number", Value: floatPtr(20)}},
				{Left: model.AlertOperand{Type: "price"}, Op: ">=", Right: model.AlertOperand{Type: "number", Value: floatPtr(50000)}},
			},
			ChartConfig: &model.ChartConfig{
				Enabled: true,
				Indicators: []model.ChartIndicatorConfig{
					{Type: "ema", Period: 20},
					{Type: "rsi"},
				},
			},
		})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if a.Condition != "compound" || a.MatchMode != "all" || a.EvalOn != "close" {
			t.Fatalf("unexpected compound defaults: %+v", a)
		}
		if a.Timeframe == nil || *a.Timeframe != "60m" {
			t.Fatalf("expected normalized timeframe 60m, got %v", a.Timeframe)
		}
		if a.Conditions[0].Left.Period != 20 {
			t.Fatalf("expected default ema period 20, got %d", a.Conditions[0].Left.Period)
		}
		if a.ChartConfig.Timeframe != "60m" || a.ChartConfig.Theme != "vela-dark" || a.ChartConfig.LastN != 180 {
			t.Fatalf("unexpected chart_config defaults: %+v", a.ChartConfig)
		}
		if a.ChartConfig.Indicators[1].Period != 14 {
			t.Fatalf("expected default rsi period 14, got %d", a.ChartConfig.Indicators[1].Period)
		}
	})

	t.Run("rejects invalid chart theme", func(t *testing.T) {
		_, err := normalizeAndValidateCreate(1, model.CreatePriceAlertRequest{
			Symbol:      "BTCUSDT",
			TargetPrice: 50000,
			ChartConfig: &model.ChartConfig{Enabled: true, Theme: "unknown-theme"},
		})
		if err == nil {
			t.Fatal("expected error for invalid chart theme")
		}
	})

	t.Run("rejects compound without timeframe", func(t *testing.T) {
		_, err := normalizeAndValidateCreate(1, model.CreatePriceAlertRequest{
			Symbol: "BTCUSDT",
			Conditions: []model.AlertCondition{
				{Left: model.AlertOperand{Type: "rsi", Period: 14}, Op: ">", Right: model.AlertOperand{Type: "number", Value: floatPtr(70)}},
			},
		})
		if err == nil {
			t.Fatal("expected error when timeframe missing")
		}
	})

	t.Run("rejects legacy without target_price", func(t *testing.T) {
		_, err := normalizeAndValidateCreate(1, model.CreatePriceAlertRequest{
			Symbol: "BTCUSDT",
		})
		if err == nil {
			t.Fatal("expected error when target_price and conditions are both missing")
		}
	})
}

func makeBars(closes []float64) []analysis.Bar {
	bars := make([]analysis.Bar, len(closes))
	for i, c := range closes {
		bars[i] = analysis.Bar{
			Time:   int64(1700000000000 + i*900000),
			Open:   c,
			High:   c + 1,
			Low:    c - 1,
			Close:  c,
			Volume: 100,
		}
	}
	return bars
}

func TestEvaluateCompoundAlert(t *testing.T) {
	tf := "15m"
	alert := model.PriceAlert{
		ID:        1,
		Symbol:    "BTCUSDT",
		Condition: "compound",
		Timeframe: &tf,
		MatchMode: "all",
		EvalOn:    "close",
		Conditions: []model.AlertCondition{
			{Left: model.AlertOperand{Type: "ema", Period: 5}, Op: ">", Right: model.AlertOperand{Type: "number", Value: floatPtr(20)}},
			{Left: model.AlertOperand{Type: "price"}, Op: ">=", Right: model.AlertOperand{Type: "number", Value: floatPtr(100)}},
		},
	}

	t.Run("not ready when insufficient bars", func(t *testing.T) {
		_, _, _, ready := evaluateCompoundAlert(compoundAlertState{alert: alert}, makeBars([]float64{50, 60}))
		if ready {
			t.Fatal("expected ready=false when fewer bars than EMA period")
		}
	})

	t.Run("seeds baseline then triggers on false->true transition", func(t *testing.T) {
		barsLow := makeBars([]float64{90, 90, 90, 90, 90, 90})
		trig, st, _, ready := evaluateCompoundAlert(compoundAlertState{alert: alert}, barsLow)
		if !ready || trig || !st.hasPrev || st.prevMatch {
			t.Fatalf("expected seeded false baseline, got ready=%v trig=%v hasPrev=%v prevMatch=%v", ready, trig, st.hasPrev, st.prevMatch)
		}

		barsHigh := makeBars([]float64{90, 90, 90, 90, 90, 90, 105})
		trig, _, vals, ready := evaluateCompoundAlert(st, barsHigh)
		if !ready || !trig {
			t.Fatalf("expected trigger on transition to true, got ready=%v trig=%v", ready, trig)
		}
		if vals["price"] != 105 || vals["ema(5)"] <= 20 {
			t.Fatalf("unexpected triggered values: %+v", vals)
		}
	})

	t.Run("does not fire immediately if already true on first observation", func(t *testing.T) {
		barsHigh := makeBars([]float64{110, 110, 110, 110, 110, 110})
		trig, st, _, ready := evaluateCompoundAlert(compoundAlertState{alert: alert}, barsHigh)
		if !ready || trig || !st.prevMatch {
			t.Fatalf("expected seeded true without immediate trigger, got ready=%v trig=%v prevMatch=%v", ready, trig, st.prevMatch)
		}
	})
}

type fakeAlertRepo struct {
	mu     sync.Mutex
	nextID int64
	items  map[int64]*model.PriceAlert
	trig   map[int64]map[string]float64
}

func newFakeAlertRepo() *fakeAlertRepo {
	return &fakeAlertRepo{
		nextID: 1,
		items:  make(map[int64]*model.PriceAlert),
		trig:   make(map[int64]map[string]float64),
	}
}

func (f *fakeAlertRepo) Create(_ context.Context, a *model.PriceAlert) (*model.PriceAlert, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	cp := *a
	cp.ID = f.nextID
	f.nextID++
	cp.IsActive = true
	f.items[cp.ID] = &cp
	out := cp
	return &out, nil
}

func (f *fakeAlertRepo) ListByUser(_ context.Context, _ int64) ([]model.PriceAlert, error) {
	return nil, nil
}

func (f *fakeAlertRepo) ListActive(_ context.Context) ([]model.PriceAlert, error) {
	return nil, nil
}

func (f *fakeAlertRepo) MarkTriggered(_ context.Context, id int64, price float64, vals map[string]float64) (*model.PriceAlert, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	a := f.items[id]
	a.IsActive = false
	a.TriggeredPrice = &price
	a.TriggeredValues = vals
	f.trig[id] = vals
	cp := *a
	return &cp, nil
}

func (f *fakeAlertRepo) Delete(_ context.Context, _, id int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.items, id)
	return nil
}

type fakeCandleRepo struct {
	candles []tfCandle.TimeframeCandle
}

func (f *fakeCandleRepo) UpsertBatch(_ context.Context, _ tfCandle.Timeframe, _ []tfCandle.TimeframeCandle) error {
	return nil
}
func (f *fakeCandleRepo) GetHistoryByRange(_ context.Context, _ tfCandle.Timeframe, _ string, _, _ int64) ([]tfCandle.TimeframeCandle, error) {
	return f.candles, nil
}
func (f *fakeCandleRepo) GetHistoryByCountback(_ context.Context, _ tfCandle.Timeframe, _ string, _ int64, _ int) ([]tfCandle.TimeframeCandle, error) {
	return f.candles, nil
}
func (f *fakeCandleRepo) GetLiveCandle(_ context.Context, _ tfCandle.Timeframe, _ string) (*tfCandle.TimeframeCandle, error) {
	return nil, nil
}

func TestCheckCandle_TriggersWithChartPNG(t *testing.T) {
	expectedPNG := []byte("\x89PNG\r\n\x1a\nalert-chart")
	chartSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(expectedPNG)
	}))
	defer chartSrv.Close()

	baseTime := int64(1700000000000)
	history := make([]tfCandle.TimeframeCandle, 25)
	for i := range history {
		history[i] = tfCandle.TimeframeCandle{
			Symbol: "BTCUSDT",
			O:      "49000",
			H:      "49500",
			L:      "48900",
			C:      "49000",
			V:      "100",
			T:      baseTime + int64(i)*900000,
		}
	}

	repo := newFakeAlertRepo()
	candleRepo := &fakeCandleRepo{candles: history}
	svc := NewPriceAlertService(repo, nil, "")
	svc.SetCandleRepo(candleRepo)
	svc.SetChartClient(chartclient.NewClient(chartSrv.URL, nil))

	eventCh := make(chan AlertTriggerEvent, 1)
	svc.SetNotifier(func(ev AlertTriggerEvent) {
		eventCh <- ev
	})

	_, err := svc.Create(context.Background(), 7, model.CreatePriceAlertRequest{
		Symbol:    "BTCUSDT",
		Timeframe: "15m",
		MatchMode: "all",
		EvalOn:    "close",
		Conditions: []model.AlertCondition{
			{Left: model.AlertOperand{Type: "ema", Period: 20}, Op: ">", Right: model.AlertOperand{Type: "number", Value: floatPtr(20)}},
			{Left: model.AlertOperand{Type: "price"}, Op: ">=", Right: model.AlertOperand{Type: "number", Value: floatPtr(50000)}},
		},
		ChartConfig: &model.ChartConfig{
			Enabled:   true,
			Timeframe: "1h",
			Theme:     "vela-dark",
			Indicators: []model.ChartIndicatorConfig{
				{Type: "ema", Period: 20},
			},
		},
	})
	if err != nil {
		t.Fatalf("Create failed: %v", err)
	}

	lastT := history[len(history)-1].T
	// Bar 1 closes below 50000 -> seeds false baseline.
	svc.CheckCandle(tfCandle.TF15m, &tfCandle.TimeframeCandle{
		Symbol: "BTCUSDT", O: "49000", H: "49500", L: "48900", C: "49200", V: "120", T: lastT + 900000,
	})
	// Update that bar to >= 50000.
	svc.CheckCandle(tfCandle.TF15m, &tfCandle.TimeframeCandle{
		Symbol: "BTCUSDT", O: "49000", H: "50200", L: "48900", C: "50100", V: "150", T: lastT + 900000,
	})
	// Rollover closes the 50100 bar -> triggers!
	svc.CheckCandle(tfCandle.TF15m, &tfCandle.TimeframeCandle{
		Symbol: "BTCUSDT", O: "50100", H: "50300", L: "50050", C: "50150", V: "20", T: lastT + 2*900000,
	})

	select {
	case ev := <-eventCh:
		if ev.TriggeredPrice != 50100 {
			t.Fatalf("expected triggered price 50100, got %v", ev.TriggeredPrice)
		}
		if string(ev.ChartPNG) != string(expectedPNG) {
			t.Fatalf("expected PNG %q, got %q", expectedPNG, ev.ChartPNG)
		}
		if ev.TriggeredValues["ema(20)"] <= 20 || ev.TriggeredValues["price"] != 50100 {
			t.Fatalf("unexpected triggered values: %+v", ev.TriggeredValues)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for indicator alert trigger event")
	}

	svc.mu.Lock()
	remaining := len(svc.compound[tfKey{symbol: "BTCUSDT", timeframe: "15m"}])
	bufRemaining := len(svc.buffers[tfKey{symbol: "BTCUSDT", timeframe: "15m"}])
	svc.mu.Unlock()
	if remaining != 0 || bufRemaining != 0 {
		t.Fatalf("expected compound alert & buffer cleaned up, got alerts=%d buf=%d", remaining, bufRemaining)
	}
}
