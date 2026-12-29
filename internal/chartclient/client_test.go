package chartclient

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/hossen/safar-trade/internal/analysis"
	"github.com/hossen/safar-trade/internal/model"
)

func TestRenderPNG_DisabledNoOp(t *testing.T) {
	c := NewClient("", nil)
	if c.Enabled() {
		t.Fatal("expected disabled client when endpoint is empty")
	}
	b, err := c.RenderPNG(context.Background(), "BTCUSDT", "15m", []analysis.Bar{{Time: 1, Open: 1, High: 2, Low: 0.5, Close: 1.5, Volume: 10}}, nil)
	if err != nil || b != nil {
		t.Fatalf("expected (nil, nil), got (%v, %v)", b, err)
	}
}

func TestRenderPNG_PayloadAndIndicators(t *testing.T) {
	var captured map[string]any
	fakePNG := []byte("\x89PNG\r\n\x1a\nfake-png-data")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("expected POST, got %s", r.Method)
		}
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Errorf("failed to decode request body: %v", err)
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(fakePNG)
	}))
	defer srv.Close()

	bars := make([]analysis.Bar, 30)
	for i := range bars {
		base := 100.0 + float64(i)
		bars[i] = analysis.Bar{
			Time:   int64(1700000000000 + i*60000),
			Open:   base,
			High:   base + 2,
			Low:    base - 1,
			Close:  base + 1,
			Volume: 50,
		}
	}

	client := NewClient(srv.URL, nil)
	got, err := client.RenderPNG(context.Background(), "BTCUSDT", "1h", bars, &model.ChartConfig{
		Enabled:   true,
		Timeframe: "1h",
		Theme:     "tradingview-dark",
		LastN:     50,
		Indicators: []model.ChartIndicatorConfig{
			{Type: "ema", Period: 20},
			{Type: "rsi", Period: 14},
			{Type: "atr", Period: 14},
		},
	})
	if err != nil {
		t.Fatalf("RenderPNG failed: %v", err)
	}
	if string(got) != string(fakePNG) {
		t.Fatalf("unexpected PNG bytes: %q", got)
	}
	if captured["format"] != "png" {
		t.Fatalf("expected format=png, got %v", captured["format"])
	}
	if captured["theme"] != "tradingview-dark" {
		t.Fatalf("expected theme=tradingview-dark, got %v", captured["theme"])
	}
	if captured["timeframe"] != "1h" {
		t.Fatalf("expected timeframe=1h, got %v", captured["timeframe"])
	}
	if int(captured["height"].(float64)) != subPaneHeight {
		t.Fatalf("expected default sub-pane height %d, got %v", subPaneHeight, captured["height"])
	}
	// lastN clamped to len(bars)=30
	if int(captured["lastN"].(float64)) != 30 {
		t.Fatalf("expected lastN clamped to 30, got %v", captured["lastN"])
	}

	inds, ok := captured["indicators"].([]any)
	if !ok || len(inds) != 3 {
		t.Fatalf("expected 3 indicators, got %#v", captured["indicators"])
	}
	atrInd := inds[2].(map[string]any)
	if atrInd["type"] != "custom" || atrInd["pane"] != "subpane" {
		t.Fatalf("expected atr mapped to custom subpane, got %#v", atrInd)
	}
}

func TestRenderPNG_HTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"boom"}`))
	}))
	defer srv.Close()

	client := NewClient(srv.URL, nil)
	_, err := client.RenderPNG(context.Background(), "BTCUSDT", "15m", []analysis.Bar{{Time: 1, Open: 1, High: 2, Low: 0.5, Close: 1.5}}, nil)
	if err == nil {
		t.Fatal("expected error on 500 response")
	}
}
