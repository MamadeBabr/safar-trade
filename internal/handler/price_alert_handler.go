package handler

import (
	"context"
	"net/http"
	"strconv"

	"github.com/danielgtaylor/huma/v2"

	"github.com/hossen/safar-trade/internal/middleware"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/service"
)

// PriceAlertHandler exposes REST endpoints for user price alerts.
type PriceAlertHandler struct {
	svc *service.PriceAlertService
}

// NewPriceAlertHandler constructs a new PriceAlertHandler.
func NewPriceAlertHandler(svc *service.PriceAlertService) *PriceAlertHandler {
	return &PriceAlertHandler{svc: svc}
}

// RegisterRoutes registers OpenAPI 3.1 endpoints for price alerts under bearerAuth.
func (h *PriceAlertHandler) RegisterRoutes(api huma.API, authMW huma.Middlewares) {
	huma.Register(api, huma.Operation{
		OperationID: "list-price-alerts",
		Method:      http.MethodGet,
		Path:        "/api/v1/price-alerts",
		Summary:     "List user price alerts",
		Tags:        []string{"Price Alerts"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct{}) (*struct {
		Body struct {
			Alerts []model.PriceAlert `json:"alerts"`
		}
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		alerts, err := h.svc.ListByUser(ctx, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list price alerts: " + err.Error())
		}
		return &struct {
			Body struct {
				Alerts []model.PriceAlert `json:"alerts"`
			}
		}{
			Body: struct {
				Alerts []model.PriceAlert `json:"alerts"`
			}{
				Alerts: alerts,
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "create-price-alert",
		Method:      http.MethodPost,
		Path:        "/api/v1/price-alerts",
		Summary:     "Create a price or indicator alert",
		Description: "Supports either legacy single price alerts (condition + target_price) or compound indicator alerts (timeframe + conditions). Optionally attach chart_config JSONB to render a PNG snapshot via svg-lib and deliver it over Telegram when triggered.",
		Tags:        []string{"Price Alerts"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Body model.CreatePriceAlertRequest
	}) (*struct {
		Body model.PriceAlert
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		created, err := h.svc.Create(ctx, userID, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct{ Body model.PriceAlert }{Body: *created}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-price-alert",
		Method:      http.MethodDelete,
		Path:        "/api/v1/price-alerts/{id}",
		Summary:     "Delete a price alert",
		Tags:        []string{"Price Alerts"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		ID string `path:"id" doc:"Alert ID"`
	}) (*struct {
		Body struct {
			Message string `json:"message"`
		}
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		id, err := strconv.ParseInt(input.ID, 10, 64)
		if err != nil || id <= 0 {
			return nil, huma.Error400BadRequest("invalid alert id")
		}
		if err := h.svc.Delete(ctx, userID, id); err != nil {
			return nil, huma.Error404NotFound(err.Error())
		}
		return &struct {
			Body struct {
				Message string `json:"message"`
			}
		}{
			Body: struct {
				Message string `json:"message"`
			}{
				Message: "price alert deleted",
			},
		}, nil
	})
}
