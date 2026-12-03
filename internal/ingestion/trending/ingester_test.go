package trending_test

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hossen/safar-trade/internal/ingestion/trending"
	"github.com/hossen/safar-trade/internal/model"
)

const sampleBinancePayload = `{
  "code": "000000",
  "message": null,
  "messageDetail": null,
  "data": {
    "body": {
      "data": [
        {
          "id": 41935,
          "name": "GTA6CAT (thegta6cat.com)",
          "symbol": "GATO",
          "slug": "gta6cat",
          "is_active": 1,
          "infinite_supply": false,
          "is_fiat": 0,
          "circulating_supply": 986932387.917903,
          "total_supply": 986932387.917903,
          "max_supply": 986937761,
          "date_added": "2026-08-27T21:15:04.000Z",
          "num_market_pairs": 9,
          "cmc_rank": 1895,
          "last_updated": "2026-12-02T19:29:33.120Z",
          "tvl_ratio": null,
          "platform": {
            "id": 5426,
            "slug": "solana",
            "name": "Solana",
            "symbol": "SOL",
            "token_address": "HsprHxBRgiVaQdRf3TnKNuZZtaX9JUSPgMFdAkk6pump"
          },
          "self_reported_circulating_supply": 986937761,
          "self_reported_market_cap": 913742.956412157,
          "unlocked_circulating_supply": null,
          "unlocked_market_cap": null,
          "minted_market_cap": 913737.98,
          "quote": {
            "USD": {
              "price": 0.000925836453441928,
              "volume_24h": 244249.512275132,
              "cex_volume_24h": 84765.5114769554,
              "dex_volume_24h": 159484.000798176,
              "volume_change_24h": 122.209601272803,
              "percent_change_1h": -9.184414291092,
              "percent_change_24h": -31.043127501554,
              "percent_change_7d": -27.195678832481,
              "percent_change_30d": -91.575799113966,
              "percent_change_60d": -41.674792782193,
              "percent_change_90d": -53.099612103663,
              "market_cap": 913737.981816885,
              "market_cap_dominance": 0,
              "fully_diluted_market_cap": 913742.96,
              "tvl": null,
              "last_updated": "2026-12-02T19:29:33.120Z"
            }
          },
          "tags": [
            "memes",
            "solana-ecosystem",
            "pump-fun-ecosystem"
          ]
        }
      ]
    }
  }
}`

type mockClient struct {
	fetchFn func(ctx context.Context) ([]model.RawTrendingToken, error)
}

func (m *mockClient) FetchTrending(ctx context.Context) ([]model.RawTrendingToken, error) {
	if m.fetchFn != nil {
		return m.fetchFn(ctx)
	}
	return nil, errors.New("fetchFn not implemented")
}

type mockTrendingStore struct {
	saveAllFn func(ctx context.Context, tokens []model.TrendingToken) (int, error)
	getByIDFn func(ctx context.Context, id int64) (*model.TrendingToken, error)
	listFn    func(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error)
}

func (m *mockTrendingStore) SaveAll(ctx context.Context, tokens []model.TrendingToken) (int, error) {
	if m.saveAllFn != nil {
		return m.saveAllFn(ctx, tokens)
	}
	return len(tokens), nil
}

func (m *mockTrendingStore) GetByID(ctx context.Context, id int64) (*model.TrendingToken, error) {
	if m.getByIDFn != nil {
		return m.getByIDFn(ctx, id)
	}
	return nil, errors.New("getByIDFn not implemented")
}

func (m *mockTrendingStore) List(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error) {
	if m.listFn != nil {
		return m.listFn(ctx, limit, offset)
	}
	return nil, errors.New("listFn not implemented")
}

func TestClient_FetchTrending(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	t.Run("parses Binance CMC trending payload and retries transient 500s", func(t *testing.T) {
		var attempts atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if attempts.Add(1) == 1 {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte("temporary error"))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(sampleBinancePayload))
		}))
		defer srv.Close()

		client, err := trending.NewClientWithOptions(srv.URL, time.Millisecond, logger)
		if err != nil {
			t.Fatalf("failed to create client: %v", err)
		}

		tokens, err := client.FetchTrending(context.Background())
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}

		if len(tokens) != 1 {
			t.Fatalf("expected 1 token, got %d", len(tokens))
		}
		tok := tokens[0]
		if tok.ID != 41935 || tok.Symbol != "GATO" {
			t.Errorf("unexpected token identity: id=%d symbol=%s", tok.ID, tok.Symbol)
		}
		if tok.Platform == nil || tok.Platform.Slug != "solana" {
			t.Errorf("expected solana platform, got %+v", tok.Platform)
		}
		if tok.Quote.USD == nil || tok.Quote.USD.Price == nil || *tok.Quote.USD.Price <= 0 {
			t.Errorf("expected valid USD quote price, got %+v", tok.Quote.USD)
		}
		if len(tok.Tags) != 3 {
			t.Errorf("expected 3 tags, got %v", tok.Tags)
		}
	})

	t.Run("returns error on non-000000 response code", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"code":"100001","message":"rate limited","data":{"body":{"data":[]}}}`))
		}))
		defer srv.Close()

		client, err := trending.NewClientWithOptions(srv.URL, time.Millisecond, logger)
		if err != nil {
			t.Fatalf("failed to create client: %v", err)
		}

		_, err = client.FetchTrending(context.Background())
		if err == nil {
			t.Fatal("expected error for non-000000 code, got nil")
		}
	})
}

func TestIngester_Ingest(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	price := 0.000925836453441928
	pct24h := -31.043127501554
	maxSupply := 986937761.0

	sampleRaw := []model.RawTrendingToken{
		{
			ID:             41935,
			Name:           "GTA6CAT (thegta6cat.com)",
			Symbol:         "GATO",
			Slug:           "gta6cat",
			IsActive:       1,
			MaxSupply:      &maxSupply,
			DateAdded:      "2026-08-27T21:15:04.000Z",
			NumMarketPairs: 9,
			CMCRank:        1895,
			LastUpdated:    "2026-12-02T19:29:33.120Z",
			Platform: &model.RawTrendingPlatform{
				ID:           5426,
				Slug:         "solana",
				Name:         "Solana",
				Symbol:       "SOL",
				TokenAddress: "HsprHxBRgiVaQdRf3TnKNuZZtaX9JUSPgMFdAkk6pump",
			},
			Quote: struct {
				USD *model.RawTrendingQuoteUSD `json:"USD"`
			}{
				USD: &model.RawTrendingQuoteUSD{
					Price:            &price,
					PercentChange24h: &pct24h,
					LastUpdated:      "2026-12-02T19:29:33.120Z",
				},
			},
			Tags: []string{"memes", "solana-ecosystem"},
		},
	}

	t.Run("successfully fetches, transforms, and stores trending tokens", func(t *testing.T) {
		tmpFile := filepath.Join(t.TempDir(), "trending.json")

		clientMock := &mockClient{
			fetchFn: func(ctx context.Context) ([]model.RawTrendingToken, error) {
				return sampleRaw, nil
			},
		}

		var savedTokens []model.TrendingToken
		storeMock := &mockTrendingStore{
			saveAllFn: func(ctx context.Context, tokens []model.TrendingToken) (int, error) {
				savedTokens = tokens
				return len(tokens), nil
			},
		}

		ing := trending.NewIngester(clientMock, storeMock, logger, tmpFile)
		res, err := ing.Ingest(context.Background())
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}

		if res.TotalTokens != 1 || res.Saved != 1 || res.Status != "success" {
			t.Errorf("unexpected ingestion result: %+v", res)
		}
		if len(savedTokens) != 1 {
			t.Fatalf("expected 1 saved token, got %d", len(savedTokens))
		}

		tok := savedTokens[0]
		if tok.ID != 41935 || tok.RankPosition != 1 || tok.Symbol != "GATO" {
			t.Errorf("unexpected token fields: %+v", tok)
		}
		if tok.DateAdded == nil || tok.LastUpdated == nil || tok.QuoteUSD == nil || tok.QuoteUSD.LastUpdated == nil {
			t.Errorf("expected parsed timestamps, got DateAdded=%v LastUpdated=%v Quote=%+v", tok.DateAdded, tok.LastUpdated, tok.QuoteUSD)
		}

		if _, err := os.Stat(tmpFile); os.IsNotExist(err) {
			t.Errorf("expected fallback JSON file %s to exist", tmpFile)
		}
	})

	t.Run("gracefully falls back to JSON when redis is offline", func(t *testing.T) {
		tmpFile := filepath.Join(t.TempDir(), "trending_fallback.json")

		clientMock := &mockClient{
			fetchFn: func(ctx context.Context) ([]model.RawTrendingToken, error) {
				return sampleRaw, nil
			},
		}
		storeMock := &mockTrendingStore{
			saveAllFn: func(ctx context.Context, tokens []model.TrendingToken) (int, error) {
				return 0, errors.New("dial tcp connection refused")
			},
		}

		ing := trending.NewIngester(clientMock, storeMock, logger, tmpFile)
		res, err := ing.Ingest(context.Background())
		if err != nil {
			t.Fatalf("expected degraded success with JSON fallback, got: %v", err)
		}

		if res.Saved != 0 || res.TotalTokens != 1 {
			t.Errorf("unexpected degraded result: %+v", res)
		}

		readBack, err := trending.ReadTokensFromJSON(tmpFile, 10, 0)
		if err != nil {
			t.Fatalf("failed to read fallback JSON: %v", err)
		}
		if len(readBack) != 1 || readBack[0].ID != 41935 {
			t.Errorf("unexpected tokens read from JSON fallback: %+v", readBack)
		}
	})

	t.Run("returns error when client fetch fails", func(t *testing.T) {
		clientMock := &mockClient{
			fetchFn: func(ctx context.Context) ([]model.RawTrendingToken, error) {
				return nil, errors.New("network timeout")
			},
		}
		ing := trending.NewIngester(clientMock, &mockTrendingStore{}, logger, "")
		if _, err := ing.Ingest(context.Background()); err == nil {
			t.Fatal("expected error, got nil")
		}
	})
}
