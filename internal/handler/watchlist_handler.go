package handler

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/hossen/safar-trade/internal/middleware"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/repository"
)

const maxWatchlistSymbols = 50

// WatchlistHandler manages per-user saved watchlists.
type WatchlistHandler struct {
	repo repository.WatchlistRepository
}

// NewWatchlistHandler constructs a new WatchlistHandler.
func NewWatchlistHandler(repo repository.WatchlistRepository) *WatchlistHandler {
	return &WatchlistHandler{repo: repo}
}

func normalizeWatchlistSymbols(input []string) []string {
	seen := make(map[string]struct{}, len(input))
	out := make([]string, 0, len(input))
	for _, s := range input {
		sym := strings.ToUpper(strings.TrimSpace(s))
		if sym == "" || len(sym) > 32 {
			continue
		}
		if _, exists := seen[sym]; exists {
			continue
		}
		seen[sym] = struct{}{}
		out = append(out, sym)
		if len(out) >= maxWatchlistSymbols {
			break
		}
	}
	return out
}

// RegisterRoutes registers OpenAPI 3.1 endpoints for per-user watchlists.
func (h *WatchlistHandler) RegisterRoutes(api huma.API, authMW huma.Middlewares) {
	huma.Register(api, huma.Operation{
		OperationID: "get-watchlist",
		Method:      http.MethodGet,
		Path:        "/api/v1/watchlist",
		Summary:     "Get user watchlist",
		Description: "Returns the authenticated user's saved watchlist, or the default watchlist if none has been saved.",
		Tags:        []string{"Watchlist"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct{}) (*struct {
		Body model.WatchlistResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		wl, err := h.repo.Get(ctx, userID)
		if err != nil {
			if errors.Is(err, repository.ErrNotFound) {
				defaults := make([]string, len(model.DefaultWatchlistSymbols))
				copy(defaults, model.DefaultWatchlistSymbols)
				return &struct{ Body model.WatchlistResponse }{
					Body: model.WatchlistResponse{
						Symbols:   defaults,
						IsDefault: true,
					},
				}, nil
			}
			return nil, huma.Error500InternalServerError("failed to load watchlist: " + err.Error())
		}

		if len(wl.Symbols) == 0 {
			defaults := make([]string, len(model.DefaultWatchlistSymbols))
			copy(defaults, model.DefaultWatchlistSymbols)
			return &struct{ Body model.WatchlistResponse }{
				Body: model.WatchlistResponse{
					Symbols:   defaults,
					IsDefault: true,
					UpdatedAt: &wl.UpdatedAt,
				},
			}, nil
		}

		return &struct{ Body model.WatchlistResponse }{
			Body: model.WatchlistResponse{
				Symbols:   wl.Symbols,
				IsDefault: false,
				UpdatedAt: &wl.UpdatedAt,
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "update-watchlist",
		Method:      http.MethodPut,
		Path:        "/api/v1/watchlist",
		Summary:     "Save user watchlist",
		Description: "Replaces the authenticated user's saved watchlist symbols (max 50, deduplicated, uppercased). Saving an empty list restores the default watchlist.",
		Tags:        []string{"Watchlist"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Body model.UpdateWatchlistRequest
	}) (*struct {
		Body model.WatchlistResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		normalized := normalizeWatchlistSymbols(input.Body.Symbols)
		saved, err := h.repo.Upsert(ctx, userID, normalized)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to save watchlist: " + err.Error())
		}

		if len(saved.Symbols) == 0 {
			defaults := make([]string, len(model.DefaultWatchlistSymbols))
			copy(defaults, model.DefaultWatchlistSymbols)
			return &struct{ Body model.WatchlistResponse }{
				Body: model.WatchlistResponse{
					Symbols:   defaults,
					IsDefault: true,
					UpdatedAt: &saved.UpdatedAt,
				},
			}, nil
		}

		return &struct{ Body model.WatchlistResponse }{
			Body: model.WatchlistResponse{
				Symbols:   saved.Symbols,
				IsDefault: false,
				UpdatedAt: &saved.UpdatedAt,
			},
		}, nil
	})
}
