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

// DemoHandler exposes OpenAPI 3.1 endpoints for token-gated leveraged demo trading and replay.
type DemoHandler struct {
	svc *service.DemoService
}

// NewDemoHandler constructs a new DemoHandler.
func NewDemoHandler(svc *service.DemoService) *DemoHandler {
	return &DemoHandler{svc: svc}
}

func parsePathID(raw, label string) (int64, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, huma.Error400BadRequest("invalid " + label)
	}
	return id, nil
}

// RegisterRoutes registers demo trading routes protected by JWT bearerAuth.
func (h *DemoHandler) RegisterRoutes(api huma.API, authMW huma.Middlewares) {
	sec := []map[string][]string{{"bearerAuth": {}}}

	// 1. Create a token-gated demo account (max 7 days)
	huma.Register(api, huma.Operation{
		OperationID: "create-demo-account",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts",
		Summary:     "Create a token-gated demo trading account (up to 7 days)",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		Body model.CreateDemoAccountRequest
	}) (*struct {
		Body model.CreateDemoAccountResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		res, err := h.svc.CreateAccount(ctx, userID, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct{ Body model.CreateDemoAccountResponse }{Body: *res}, nil
	})

	// 2. Activate / open demo account by raw token
	huma.Register(api, huma.Operation{
		OperationID: "activate-demo-token",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts/activate",
		Summary:     "Activate and inspect a demo account using its access token",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		Body model.ActivateDemoTokenRequest
	}) (*struct {
		Body model.DemoAccountSummary
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		summary, err := h.svc.ActivateByToken(ctx, userID, input.Body.Token)
		if err != nil {
			return nil, huma.Error404NotFound(err.Error())
		}
		return &struct{ Body model.DemoAccountSummary }{Body: *summary}, nil
	})

	// 3. List user's demo accounts
	huma.Register(api, huma.Operation{
		OperationID: "list-demo-accounts",
		Method:      http.MethodGet,
		Path:        "/api/v1/demo/accounts",
		Summary:     "List user demo trading accounts",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct{}) (*struct {
		Body struct {
			Accounts []model.DemoAccount `json:"accounts"`
		}
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		accounts, err := h.svc.ListAccounts(ctx, userID)
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to list demo accounts: " + err.Error())
		}
		return &struct {
			Body struct {
				Accounts []model.DemoAccount `json:"accounts"`
			}
		}{
			Body: struct {
				Accounts []model.DemoAccount `json:"accounts"`
			}{Accounts: accounts},
		}, nil
	})

	// 4. Get full summary of a demo account
	huma.Register(api, huma.Operation{
		OperationID: "get-demo-account",
		Method:      http.MethodGet,
		Path:        "/api/v1/demo/accounts/{id}",
		Summary:     "Get demo account summary, positions, orders, trades, and stats",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID string `path:"id"`
	}) (*struct {
		Body model.DemoAccountSummary
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		id, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		summary, err := h.svc.GetSummary(ctx, userID, id)
		if err != nil {
			return nil, huma.Error404NotFound(err.Error())
		}
		return &struct{ Body model.DemoAccountSummary }{Body: *summary}, nil
	})

	// 5. Close a demo account early
	huma.Register(api, huma.Operation{
		OperationID: "close-demo-account",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts/{id}/close",
		Summary:     "Close a demo account early and settle open positions",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID string `path:"id"`
	}) (*struct {
		Body model.DemoAccountSummary
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		id, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		summary, err := h.svc.CloseAccount(ctx, userID, id)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct{ Body model.DemoAccountSummary }{Body: *summary}, nil
	})

	// 6. Place a demo order (market, limit, stop_market, stop_limit)
	huma.Register(api, huma.Operation{
		OperationID: "place-demo-order",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts/{id}/orders",
		Summary:     "Place a leveraged demo order",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID   string `path:"id"`
		Body model.PlaceDemoOrderRequest
	}) (*struct {
		Body struct {
			Order    *model.DemoOrder    `json:"order"`
			Position *model.DemoPosition `json:"position,omitempty"`
		}
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		id, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		ord, pos, err := h.svc.PlaceOrder(ctx, userID, id, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct {
			Body struct {
				Order    *model.DemoOrder    `json:"order"`
				Position *model.DemoPosition `json:"position,omitempty"`
			}
		}{
			Body: struct {
				Order    *model.DemoOrder    `json:"order"`
				Position *model.DemoPosition `json:"position,omitempty"`
			}{
				Order:    ord,
				Position: pos,
			},
		}, nil
	})

	// 7. Cancel a pending order
	huma.Register(api, huma.Operation{
		OperationID: "cancel-demo-order",
		Method:      http.MethodDelete,
		Path:        "/api/v1/demo/accounts/{id}/orders/{orderId}",
		Summary:     "Cancel a pending demo order",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID      string `path:"id"`
		OrderID string `path:"orderId"`
	}) (*struct {
		Body model.DemoOrder
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		accID, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		ordID, err := parsePathID(input.OrderID, "order id")
		if err != nil {
			return nil, err
		}
		canceled, err := h.svc.CancelOrder(ctx, userID, accID, ordID)
		if err != nil {
			return nil, huma.Error404NotFound(err.Error())
		}
		return &struct{ Body model.DemoOrder }{Body: *canceled}, nil
	})

	// 8. Close or partially close an open position
	huma.Register(api, huma.Operation{
		OperationID: "close-demo-position",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts/{id}/positions/{positionId}/close",
		Summary:     "Close an open demo position (full or partial)",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID         string `path:"id"`
		PositionID string `path:"positionId"`
		Body       model.CloseDemoPositionRequest
	}) (*struct {
		Body struct {
			Position *model.DemoPosition `json:"position"`
			Trade    *model.DemoTrade    `json:"trade"`
		}
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		accID, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		posID, err := parsePathID(input.PositionID, "position id")
		if err != nil {
			return nil, err
		}
		pos, trade, err := h.svc.ClosePosition(ctx, userID, accID, posID, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct {
			Body struct {
				Position *model.DemoPosition `json:"position"`
				Trade    *model.DemoTrade    `json:"trade"`
			}
		}{
			Body: struct {
				Position *model.DemoPosition `json:"position"`
				Trade    *model.DemoTrade    `json:"trade"`
			}{
				Position: pos,
				Trade:    trade,
			},
		}, nil
	})

	// 9. Update SL / TP on an open position
	huma.Register(api, huma.Operation{
		OperationID: "update-demo-position-sltp",
		Method:      http.MethodPatch,
		Path:        "/api/v1/demo/accounts/{id}/positions/{positionId}",
		Summary:     "Update stop-loss and take-profit on an open demo position",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID         string `path:"id"`
		PositionID string `path:"positionId"`
		Body       model.UpdateDemoPositionSLTPRequest
	}) (*struct {
		Body model.DemoPosition
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		accID, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		posID, err := parsePathID(input.PositionID, "position id")
		if err != nil {
			return nil, err
		}
		updated, err := h.svc.UpdatePositionSLTP(ctx, userID, accID, posID, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct{ Body model.DemoPosition }{Body: *updated}, nil
	})

	// 10. Advance a replay-mode account by one candle bar
	huma.Register(api, huma.Operation{
		OperationID: "step-demo-replay",
		Method:      http.MethodPost,
		Path:        "/api/v1/demo/accounts/{id}/replay/step",
		Summary:     "Advance a replay-mode demo account with the next candle bar OHLC",
		Tags:        []string{"Demo Trading"},
		Middlewares: authMW,
		Security:    sec,
	}, func(ctx context.Context, input *struct {
		ID   string `path:"id"`
		Body model.ReplayStepRequest
	}) (*struct {
		Body model.ReplayStepResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}
		accID, err := parsePathID(input.ID, "account id")
		if err != nil {
			return nil, err
		}
		res, err := h.svc.StepReplay(ctx, userID, accID, input.Body)
		if err != nil {
			return nil, huma.Error400BadRequest(err.Error())
		}
		return &struct{ Body model.ReplayStepResponse }{Body: *res}, nil
	})
}
