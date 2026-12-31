package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/danielgtaylor/huma/v2"

	"github.com/hossen/safar-trade/internal/middleware"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/repository"
)

const globalLayoutSymbol = "__layout__"

// ChartStateNotifier broadcasts updated chart state to a user's active WebSocket connections.
type ChartStateNotifier func(userID int64, state model.ChartStateResponse)

// ChartStateHandler serves per-user persisted chart drawings and layout settings.
type ChartStateHandler struct {
	repo     repository.ChartStateRepository
	notifier ChartStateNotifier
}

// NewChartStateHandler constructs a new ChartStateHandler.
func NewChartStateHandler(repo repository.ChartStateRepository) *ChartStateHandler {
	return &ChartStateHandler{repo: repo}
}

// SetStateNotifier registers a callback invoked after a successful REST PUT so
// all other connected devices/tabs for the user receive the update in real time.
func (h *ChartStateHandler) SetStateNotifier(fn ChartStateNotifier) {
	h.notifier = fn
}

func normalizeChartSymbol(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	if trimmed == globalLayoutSymbol {
		return globalLayoutSymbol
	}
	return strings.ToUpper(trimmed)
}

func defaultDrawingsJSON() json.RawMessage {
	return json.RawMessage(`{"version":1,"drawings":[]}`)
}

func defaultLayoutJSON() json.RawMessage {
	return json.RawMessage(`{}`)
}

// RegisterRoutes registers OpenAPI 3.1 endpoints for saving/loading user chart drawings and layout.
func (h *ChartStateHandler) RegisterRoutes(api huma.API, authMW huma.Middlewares) {
	huma.Register(api, huma.Operation{
		OperationID: "get-chart-state",
		Method:      http.MethodGet,
		Path:        "/api/v1/chart-state",
		Summary:     "Get saved chart drawings and layout",
		Description: "Returns the authenticated user's saved drawings or global layout for the specified symbol (use '__layout__' for global chart layout).",
		Tags:        []string{"Chart State"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Symbol string `query:"symbol" required:"true" example:"BTCUSDT" doc:"Trading symbol or '__layout__'"`
	}) (*struct {
		Body model.ChartStateResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		symbol := normalizeChartSymbol(input.Symbol)
		if symbol == "" || len(symbol) > 64 {
			return nil, huma.Error400BadRequest("symbol must be between 1 and 64 characters")
		}

		st, err := h.repo.Get(ctx, userID, symbol)
		if err != nil {
			if errors.Is(err, repository.ErrNotFound) {
				return &struct{ Body model.ChartStateResponse }{
					Body: model.ChartStateResponse{
						Symbol:    symbol,
						Timeframe: "15m",
						Drawings:  defaultDrawingsJSON(),
						Layout:    defaultLayoutJSON(),
					},
				}, nil
			}
			return nil, huma.Error500InternalServerError("failed to load chart state: " + err.Error())
		}

		drawings := st.Drawings
		if len(drawings) == 0 {
			drawings = defaultDrawingsJSON()
		}
		layout := st.Layout
		if len(layout) == 0 {
			layout = defaultLayoutJSON()
		}

		return &struct{ Body model.ChartStateResponse }{
			Body: model.ChartStateResponse{
				Symbol:    st.Symbol,
				Timeframe: st.Timeframe,
				Drawings:  drawings,
				Layout:    layout,
				UpdatedAt: &st.UpdatedAt,
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "save-chart-state",
		Method:      http.MethodPut,
		Path:        "/api/v1/chart-state",
		Summary:     "Save chart drawings and layout",
		Description: "Creates or updates the authenticated user's saved drawings or global layout for the specified symbol (use '__layout__' for global chart layout).",
		Tags:        []string{"Chart State"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Body model.UpsertChartStateRequest
	}) (*struct {
		Body model.ChartStateResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		symbol := normalizeChartSymbol(input.Body.Symbol)
		if symbol == "" || len(symbol) > 64 {
			return nil, huma.Error400BadRequest("symbol must be between 1 and 64 characters")
		}

		timeframe := strings.TrimSpace(input.Body.Timeframe)
		if timeframe == "" {
			timeframe = "15m"
		}
		if len(timeframe) > 16 {
			return nil, huma.Error400BadRequest("timeframe must be at most 16 characters")
		}

		drawings := input.Body.Drawings
		if len(drawings) == 0 {
			drawings = defaultDrawingsJSON()
		}
		if !json.Valid(drawings) {
			return nil, huma.Error400BadRequest("drawings must be valid JSON")
		}

		layout := input.Body.Layout
		if len(layout) == 0 {
			layout = defaultLayoutJSON()
		}
		if !json.Valid(layout) {
			return nil, huma.Error400BadRequest("layout must be valid JSON")
		}

		saved, err := h.repo.Upsert(ctx, &model.ChartState{
			UserID:    userID,
			Symbol:    symbol,
			Timeframe: timeframe,
			Drawings:  drawings,
			Layout:    layout,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to save chart state: " + err.Error())
		}

		resp := model.ChartStateResponse{
			Symbol:    saved.Symbol,
			Timeframe: saved.Timeframe,
			Drawings:  saved.Drawings,
			Layout:    saved.Layout,
			UpdatedAt: &saved.UpdatedAt,
		}
		if h.notifier != nil {
			h.notifier(userID, resp)
		}

		return &struct{ Body model.ChartStateResponse }{
			Body: resp,
		}, nil
	})
}
