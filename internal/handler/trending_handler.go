package handler

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/hossen/safar-trade/internal/ingestion/trending"
	"github.com/hossen/safar-trade/internal/middleware"
	redisStore "github.com/hossen/safar-trade/internal/storage/redis"
)

// TrendingHandler handles on-demand Binance trending gainers-losers ingestion and Redis queries.
type TrendingHandler struct {
	ingester trending.Ingester
	store    redisStore.TrendingStore
	jsonPath string
}

// NewTrendingHandler creates a new TrendingHandler instance.
func NewTrendingHandler(ingester trending.Ingester, store redisStore.TrendingStore, jsonPath string) *TrendingHandler {
	return &TrendingHandler{
		ingester: ingester,
		store:    store,
		jsonPath: jsonPath,
	}
}

// RegisterRoutes registers the trending ingestion and token query endpoints with auth, admin, and subscription protection.
func (h *TrendingHandler) RegisterRoutes(mux *http.ServeMux, authMW, adminMW, subMW middleware.Middleware) {
	mux.Handle("POST /api/v1/ingestion/trending", middleware.Protect(h.TriggerTrendingIngestion, authMW, adminMW))
	mux.Handle("GET /api/v1/trending-tokens", middleware.Protect(h.ListTrendingTokens, authMW, subMW))
	mux.Handle("GET /api/v1/trending-tokens/{id}", middleware.Protect(h.GetTrendingTokenByID, authMW, subMW))
}

// TriggerTrendingIngestion handles POST /api/v1/ingestion/trending
func (h *TrendingHandler) TriggerTrendingIngestion(w http.ResponseWriter, r *http.Request) {
	res, err := h.ingester.Ingest(r.Context())
	if err != nil {
		WriteError(w, http.StatusInternalServerError, "trending ingestion failed: "+err.Error(), nil)
		return
	}

	_ = WriteJSON(w, http.StatusOK, res)
}

// ListTrendingTokens handles GET /api/v1/trending-tokens?limit=50&offset=0
func (h *TrendingHandler) ListTrendingTokens(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()

	limit := int32(50)
	if l := query.Get("limit"); l != "" {
		if parsed, err := strconv.ParseInt(l, 10, 32); err == nil && parsed > 0 {
			limit = int32(parsed)
		}
	}

	offset := int32(0)
	if o := query.Get("offset"); o != "" {
		if parsed, err := strconv.ParseInt(o, 10, 32); err == nil && parsed >= 0 {
			offset = int32(parsed)
		}
	}

	tokens, err := h.store.List(r.Context(), limit, offset)
	if err != nil {
		if h.jsonPath != "" {
			jsonTokens, jsonErr := trending.ReadTokensFromJSON(h.jsonPath, limit, offset)
			if jsonErr == nil && len(jsonTokens) > 0 {
				_ = WriteJSON(w, http.StatusOK, map[string]any{
					"data":   jsonTokens,
					"limit":  limit,
					"offset": offset,
					"count":  len(jsonTokens),
					"source": "json_fallback (redis offline)",
				})
				return
			}
		}

		WriteError(w, http.StatusInternalServerError, "failed to list trending tokens: "+err.Error(), nil)
		return
	}

	_ = WriteJSON(w, http.StatusOK, map[string]any{
		"data":   tokens,
		"limit":  limit,
		"offset": offset,
		"count":  len(tokens),
		"source": "redis",
	})
}

// GetTrendingTokenByID handles GET /api/v1/trending-tokens/{id}
func (h *TrendingHandler) GetTrendingTokenByID(w http.ResponseWriter, r *http.Request) {
	idStr := r.PathValue("id")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		WriteError(w, http.StatusBadRequest, "invalid token id: must be a positive integer", nil)
		return
	}

	token, err := h.store.GetByID(r.Context(), id)
	if err != nil {
		if errors.Is(err, redisStore.ErrNotFound) {
			WriteError(w, http.StatusNotFound, "trending token not found", nil)
			return
		}

		if h.jsonPath != "" {
			jsonTokens, jsonErr := trending.ReadTokensFromJSON(h.jsonPath, 1000, 0)
			if jsonErr == nil {
				for _, t := range jsonTokens {
					if t.ID == id {
						_ = WriteJSON(w, http.StatusOK, t)
						return
					}
				}
			}
		}

		WriteError(w, http.StatusInternalServerError, "failed to retrieve trending token", nil)
		return
	}

	_ = WriteJSON(w, http.StatusOK, token)
}
