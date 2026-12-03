package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/hossen/safar-trade/internal/handler"
	"github.com/hossen/safar-trade/internal/model"
	redisStore "github.com/hossen/safar-trade/internal/storage/redis"
)

type mockTrendingIngester struct {
	ingestFn func(ctx context.Context) (*model.TrendingIngestionResult, error)
}

func (m *mockTrendingIngester) Ingest(ctx context.Context) (*model.TrendingIngestionResult, error) {
	if m.ingestFn != nil {
		return m.ingestFn(ctx)
	}
	return &model.TrendingIngestionResult{Status: "success"}, nil
}

type mockTrendingTokenStore struct {
	saveAllFn func(ctx context.Context, tokens []model.TrendingToken) (int, error)
	getByIDFn func(ctx context.Context, id int64) (*model.TrendingToken, error)
	listFn    func(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error)
}

func (m *mockTrendingTokenStore) SaveAll(ctx context.Context, tokens []model.TrendingToken) (int, error) {
	if m.saveAllFn != nil {
		return m.saveAllFn(ctx, tokens)
	}
	return len(tokens), nil
}

func (m *mockTrendingTokenStore) GetByID(ctx context.Context, id int64) (*model.TrendingToken, error) {
	if m.getByIDFn != nil {
		return m.getByIDFn(ctx, id)
	}
	return nil, redisStore.ErrNotFound
}

func (m *mockTrendingTokenStore) List(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error) {
	if m.listFn != nil {
		return m.listFn(ctx, limit, offset)
	}
	return []model.TrendingToken{}, nil
}

func setupTrendingTestRouter(ing *mockTrendingIngester, store *mockTrendingTokenStore, jsonPath string) *http.ServeMux {
	h := handler.NewTrendingHandler(ing, store, jsonPath)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)
	return mux
}

func TestTrendingHandler_TriggerIngestion(t *testing.T) {
	mockIng := &mockTrendingIngester{
		ingestFn: func(ctx context.Context) (*model.TrendingIngestionResult, error) {
			return &model.TrendingIngestionResult{
				Status:      "success",
				TotalTokens: 50,
				Saved:       50,
				DurationMs:  180,
			}, nil
		},
	}
	router := setupTrendingTestRouter(mockIng, &mockTrendingTokenStore{}, "")

	req := httptest.NewRequest(http.MethodPost, "/api/v1/ingestion/trending", nil)
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected status 200, got %d", rec.Code)
	}

	var res model.TrendingIngestionResult
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if res.Status != "success" || res.Saved != 50 {
		t.Errorf("unexpected ingestion result: %+v", res)
	}
}

func TestTrendingHandler_ListTokens(t *testing.T) {
	now := time.Now().UTC()
	mockIng := &mockTrendingIngester{}

	t.Run("returns tokens from redis when available", func(t *testing.T) {
		mockStore := &mockTrendingTokenStore{
			listFn: func(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error) {
				return []model.TrendingToken{
					{
						ID:           41935,
						Name:         "GTA6CAT",
						Symbol:       "GATO",
						Slug:         "gta6cat",
						RankPosition: 1,
						FetchedAt:    now,
					},
				}, nil
			},
		}
		router := setupTrendingTestRouter(mockIng, mockStore, "")

		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens?limit=10", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected status 200, got %d", rec.Code)
		}

		var body map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("failed to decode response: %v", err)
		}
		if body["count"].(float64) != 1 || body["source"] != "redis" {
			t.Errorf("unexpected response body: %+v", body)
		}
	})

	t.Run("falls back to JSON file when redis fails", func(t *testing.T) {
		tmpJSON := filepath.Join(t.TempDir(), "trending_fallback.json")
		fallbackData, _ := json.Marshal([]model.TrendingToken{
			{
				ID:           41935,
				Name:         "GTA6CAT",
				Symbol:       "GATO",
				RankPosition: 1,
				FetchedAt:    now,
			},
		})
		if err := os.WriteFile(tmpJSON, fallbackData, 0644); err != nil {
			t.Fatalf("failed to write fallback file: %v", err)
		}

		mockStore := &mockTrendingTokenStore{
			listFn: func(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error) {
				return nil, errors.New("dial tcp connection refused")
			},
		}
		router := setupTrendingTestRouter(mockIng, mockStore, tmpJSON)

		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens?limit=10", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected status 200, got %d: %s", rec.Code, rec.Body.String())
		}

		var body map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		if body["count"].(float64) != 1 {
			t.Errorf("expected count 1, got %v", body["count"])
		}
	})
}

func TestTrendingHandler_GetByID(t *testing.T) {
	mockStore := &mockTrendingTokenStore{
		getByIDFn: func(ctx context.Context, id int64) (*model.TrendingToken, error) {
			if id == 41935 {
				return &model.TrendingToken{ID: 41935, Symbol: "GATO"}, nil
			}
			return nil, redisStore.ErrNotFound
		},
	}
	router := setupTrendingTestRouter(&mockTrendingIngester{}, mockStore, "")

	t.Run("found token returns 200 OK", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/41935", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected status 200, got %d", rec.Code)
		}
	})

	t.Run("missing token returns 404 Not Found", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/999", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected status 404, got %d", rec.Code)
		}
	})

	t.Run("invalid id returns 400 Bad Request", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/abc", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400, got %d", rec.Code)
		}
	})
}
