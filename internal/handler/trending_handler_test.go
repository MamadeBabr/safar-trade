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
	"github.com/hossen/safar-trade/internal/middleware"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/service"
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

type trendingTestAuthService struct{}

func (m *trendingTestAuthService) Register(ctx context.Context, req model.RegisterRequest, userAgent, ip string) (*model.AuthResponse, error) {
	return nil, nil
}
func (m *trendingTestAuthService) Login(ctx context.Context, req model.LoginRequest, userAgent, ip string) (*model.AuthResponse, error) {
	return nil, nil
}
func (m *trendingTestAuthService) RefreshToken(ctx context.Context, req model.RefreshTokenRequest, userAgent, ip string) (*model.TokenPair, error) {
	return nil, nil
}
func (m *trendingTestAuthService) Logout(ctx context.Context, refreshToken string, userID int64) error {
	return nil
}
func (m *trendingTestAuthService) ValidateAccessToken(token string) (*service.JWTClaims, error) {
	switch token {
	case "admin-token":
		return &service.JWTClaims{UserID: 1, Email: "admin@example.com", Role: "admin"}, nil
	case "sub-user-token":
		return &service.JWTClaims{UserID: 2, Email: "pro@example.com", Role: "user"}, nil
	case "free-user-token":
		return &service.JWTClaims{UserID: 3, Email: "free@example.com", Role: "user"}, nil
	default:
		return nil, service.ErrInvalidToken
	}
}

type trendingTestSubService struct{}

func (m *trendingTestSubService) ListPackages(ctx context.Context) ([]model.PackageResponse, error) {
	return nil, nil
}
func (m *trendingTestSubService) GetActiveSubscription(ctx context.Context, userID int64) (*model.SubscriptionResponse, error) {
	return nil, nil
}
func (m *trendingTestSubService) Subscribe(ctx context.Context, userID int64, req model.SubscribeRequest) (*model.SubscriptionResponse, error) {
	return nil, nil
}
func (m *trendingTestSubService) Cancel(ctx context.Context, userID int64) error {
	return nil
}
func (m *trendingTestSubService) HasActiveSubscription(ctx context.Context, userID int64) (bool, error) {
	return userID == 1 || userID == 2, nil
}

func setupTrendingTestRouter(ing *mockTrendingIngester, store *mockTrendingTokenStore, jsonPath string) *http.ServeMux {
	h := handler.NewTrendingHandler(ing, store, jsonPath)
	mux := http.NewServeMux()
	h.RegisterRoutes(
		mux,
		middleware.RequireAuth(&trendingTestAuthService{}),
		middleware.RequireAdmin(),
		middleware.RequireSubscription(&trendingTestSubService{}),
	)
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

	t.Run("requires authentication", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ingestion/trending", nil)
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("expected status 401, got %d", rec.Code)
		}
	})

	t.Run("requires admin role", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ingestion/trending", nil)
		req.Header.Set("Authorization", "Bearer sub-user-token")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected status 403, got %d", rec.Code)
		}
	})

	t.Run("allows admin to trigger ingestion", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ingestion/trending", nil)
		req.Header.Set("Authorization", "Bearer admin-token")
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
	})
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
		req.Header.Set("Authorization", "Bearer sub-user-token")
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
		req.Header.Set("Authorization", "Bearer sub-user-token")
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
	t.Run("requires auth and active subscription", func(t *testing.T) {
		router := setupTrendingTestRouter(mockIng, &mockTrendingTokenStore{}, "")

		reqNoAuth := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens", nil)
		recNoAuth := httptest.NewRecorder()
		router.ServeHTTP(recNoAuth, reqNoAuth)
		if recNoAuth.Code != http.StatusUnauthorized {
			t.Fatalf("expected status 401 without token, got %d", recNoAuth.Code)
		}

		reqFree := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens", nil)
		reqFree.Header.Set("Authorization", "Bearer free-user-token")
		recFree := httptest.NewRecorder()
		router.ServeHTTP(recFree, reqFree)
		if recFree.Code != http.StatusForbidden {
			t.Fatalf("expected status 403 for unsubscribed user, got %d", recFree.Code)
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

	t.Run("requires auth and active subscription", func(t *testing.T) {
		reqNoAuth := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/41935", nil)
		recNoAuth := httptest.NewRecorder()
		router.ServeHTTP(recNoAuth, reqNoAuth)
		if recNoAuth.Code != http.StatusUnauthorized {
			t.Fatalf("expected status 401, got %d", recNoAuth.Code)
		}

		reqFree := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/41935", nil)
		reqFree.Header.Set("Authorization", "Bearer free-user-token")
		recFree := httptest.NewRecorder()
		router.ServeHTTP(recFree, reqFree)
		if recFree.Code != http.StatusForbidden {
			t.Fatalf("expected status 403, got %d", recFree.Code)
		}
	})

	t.Run("found token returns 200 OK", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/41935", nil)
		req.Header.Set("Authorization", "Bearer sub-user-token")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected status 200, got %d", rec.Code)
		}
	})

	t.Run("missing token returns 404 Not Found", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/999", nil)
		req.Header.Set("Authorization", "Bearer sub-user-token")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusNotFound {
			t.Fatalf("expected status 404, got %d", rec.Code)
		}
	})

	t.Run("invalid id returns 400 Bad Request", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/trending-tokens/abc", nil)
		req.Header.Set("Authorization", "Bearer sub-user-token")
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)

		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected status 400, got %d", rec.Code)
		}
	})
}
