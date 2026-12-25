package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"github.com/hossen/safar-trade/internal/analysis"
	"github.com/hossen/safar-trade/internal/middleware"
	tfCandle "github.com/hossen/safar-trade/internal/processing/candle"
	"github.com/hossen/safar-trade/internal/repository"
	redisStore "github.com/hossen/safar-trade/internal/storage/redis"
	"github.com/hossen/safar-trade/internal/ws"
)

const geminiInteractionsURL = "https://generativelanguage.googleapis.com/v1beta/interactions"

var allowedAICommandActions = map[string]struct{}{
	"set_market":         {},
	"add_indicator":      {},
	"remove_indicator":   {},
	"add_drawing":        {},
	"clear_drawings":     {},
	"set_range":          {},
	"update_watchlist":   {},
	"capture_screenshot": {},
}

// AIHandler handles AI-driven chart control commands and Gemini Interactions API analysis.
type AIHandler struct {
	wsHub          *ws.Hub
	geminiAPIKey   string
	geminiModel    string
	httpClient     *http.Client
	candleRepo     tfCandle.Repository
	eventRepo      repository.EconomicEventRepository
	trendingStore  redisStore.TrendingStore
	chartStateRepo repository.ChartStateRepository
}

// NewAIHandler constructs a new AIHandler.
func NewAIHandler(wsHub *ws.Hub, geminiAPIKey, geminiModel string) *AIHandler {
	modelName := strings.TrimSpace(geminiModel)
	if modelName == "" {
		modelName = "gemini-4-hydrogen"
	}
	return &AIHandler{
		wsHub:        wsHub,
		geminiAPIKey: strings.TrimSpace(geminiAPIKey),
		geminiModel:  modelName,
		httpClient: &http.Client{
			Timeout: 45 * time.Second,
		},
	}
}

// SetContextProviders injects read-only data providers so the AI receives live market context.
func (h *AIHandler) SetContextProviders(
	candleRepo tfCandle.Repository,
	eventRepo repository.EconomicEventRepository,
	trendingStore redisStore.TrendingStore,
	chartStateRepo repository.ChartStateRepository,
) {
	h.candleRepo = candleRepo
	h.eventRepo = eventRepo
	h.trendingStore = trendingStore
	h.chartStateRepo = chartStateRepo
}

// AICommandRequest is the request body for POST /api/v1/ai/command.
type AICommandRequest struct {
	Action  string          `json:"action" validate:"required" example:"add_indicator" doc:"One of: set_market, add_indicator, remove_indicator, add_drawing, clear_drawings, set_range, update_watchlist, capture_screenshot"`
	Payload json.RawMessage `json:"payload,omitempty" doc:"Optional JSON payload for the action"`
}

// AICommandResponse is the response body for POST /api/v1/ai/command.
type AICommandResponse struct {
	Status string `json:"status" example:"dispatched"`
	Action string `json:"action" example:"add_indicator"`
}

// AIChatRequest is the request body for POST /api/v1/ai/chat.
type AIChatRequest struct {
	Message   string `json:"message" validate:"required" example:"Analyze BTCUSDT 15m, add RSI and mark key support"`
	Symbol    string `json:"symbol,omitempty" example:"BTCUSDT"`
	Timeframe string `json:"timeframe,omitempty" example:"15m"`
}

// DispatchedCommand reports a chart command executed from an AI response.
type DispatchedCommand struct {
	Action  string          `json:"action"`
	Payload json.RawMessage `json:"payload"`
}

// AIChatResponse is the response body for POST /api/v1/ai/chat.
type AIChatResponse struct {
	Status             string              `json:"status" example:"ok"`
	Model              string              `json:"model,omitempty" example:"gemini-4-hydrogen"`
	Analysis           string              `json:"analysis"`
	CommandsDispatched []DispatchedCommand `json:"commands_dispatched,omitempty"`
}

// RegisterRoutes registers OpenAPI 3.1 endpoints for AI chart control and chat.
func (h *AIHandler) RegisterRoutes(api huma.API, authMW huma.Middlewares) {
	huma.Register(api, huma.Operation{
		OperationID: "dispatch-ai-command",
		Method:      http.MethodPost,
		Path:        "/api/v1/ai/command",
		Summary:     "Dispatch a chart control command to the user's browser",
		Description: "Validates a typed chart command and pushes it over WebSocket to the authenticated user's open chart.",
		Tags:        []string{"AI Copilot"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Body AICommandRequest
	}) (*struct {
		Body AICommandResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		action := strings.TrimSpace(input.Body.Action)
		if _, ok := allowedAICommandActions[action]; !ok {
			return nil, huma.Error400BadRequest("invalid action: must be one of set_market, add_indicator, remove_indicator, add_drawing, clear_drawings, set_range, update_watchlist, capture_screenshot")
		}

		payload := input.Body.Payload
		if len(payload) == 0 {
			payload = json.RawMessage(`{}`)
		} else if !json.Valid(payload) {
			return nil, huma.Error400BadRequest("payload must be valid JSON")
		}

		h.dispatchCommand(userID, action, payload)

		return &struct{ Body AICommandResponse }{
			Body: AICommandResponse{
				Status: "dispatched",
				Action: action,
			},
		}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "ai-chat",
		Method:      http.MethodPost,
		Path:        "/api/v1/ai/chat",
		Summary:     "Analyze the chart with Gemini AI and execute chart commands",
		Description: "Sends live market context (candles, indicators, economic events, trending tokens) to Gemini Interactions API, dispatches any validated chart commands over WebSocket, and returns the analysis.",
		Tags:        []string{"AI Copilot"},
		Middlewares: authMW,
		Security: []map[string][]string{
			{"bearerAuth": {}},
		},
	}, func(ctx context.Context, input *struct {
		Body AIChatRequest
	}) (*struct {
		Body AIChatResponse
	}, error) {
		userID := middleware.GetUserID(ctx)
		if userID == 0 {
			return nil, huma.Error401Unauthorized("unauthorized")
		}

		res, err := h.Chat(ctx, userID, input.Body.Message, input.Body.Symbol, input.Body.Timeframe)
		if err != nil {
			if h.geminiAPIKey == "" {
				return nil, huma.Error503ServiceUnavailable(err.Error())
			}
			return nil, huma.Error502BadGateway("Gemini request failed: " + err.Error())
		}

		return &struct{ Body AIChatResponse }{Body: *res}, nil
	})
}

// Chat gathers live market context, calls Gemini Interactions API, dispatches validated chart
// commands over WebSocket, and returns the analysis. Reused by both HTTP and WebSocket handlers.
func (h *AIHandler) Chat(ctx context.Context, userID int64, message, symbol, timeframe string) (*AIChatResponse, error) {
	if h.geminiAPIKey == "" {
		return nil, fmt.Errorf("GEMINI_API_KEY is not configured yet")
	}

	sym := strings.ToUpper(strings.TrimSpace(symbol))
	if sym == "" {
		sym = "BTCUSDT"
	}
	tf := strings.TrimSpace(timeframe)
	if tf == "" {
		tf = "15m"
	}

	prompt := h.buildAnalysisPrompt(ctx, userID, sym, tf, message)
	rawText, err := h.callGeminiInteractions(ctx, prompt)
	if err != nil {
		return nil, err
	}

	analysisText, cmds := parseAIResponse(rawText)
	dispatched := make([]DispatchedCommand, 0, len(cmds))
	for _, c := range cmds {
		if _, ok := allowedAICommandActions[c.Action]; !ok {
			continue
		}
		p := c.Payload
		if len(p) == 0 {
			p = json.RawMessage(`{}`)
		}
		if !json.Valid(p) {
			continue
		}
		h.dispatchCommand(userID, c.Action, p)
		dispatched = append(dispatched, DispatchedCommand{Action: c.Action, Payload: p})
	}

	return &AIChatResponse{
		Status:             "ok",
		Model:              h.geminiModel,
		Analysis:           analysisText,
		CommandsDispatched: dispatched,
	}, nil
}

func (h *AIHandler) dispatchCommand(userID int64, action string, payload json.RawMessage) {
	if h.wsHub == nil {
		return
	}
	event := ws.NewServerEvent(
		"chart_command",
		"ai_command",
		map[string]any{
			"action":  action,
			"payload": json.RawMessage(payload),
		},
		"",
	)
	h.wsHub.SendToUser(userID, event)
}

func (h *AIHandler) buildAnalysisPrompt(ctx context.Context, userID int64, symbol, timeframe, userMsg string) string {
	var sb strings.Builder
	sb.WriteString("You are Safar Trade AI Copilot, an expert quantitative crypto & macro trading assistant with direct control over the user's live candlestick chart.\n")
	sb.WriteString("Respond ONLY with valid JSON (no markdown fences, no extra prose) matching this exact schema:\n")
	sb.WriteString(`{"analysis":"clear concise analysis citing exact prices and indicator values","commands":[{"action":"...","payload":{...}}]}` + "\n\n")
	sb.WriteString("Available chart command actions:\n")
	sb.WriteString(`- set_market: {"symbol":"BTCUSDT","timeframe":"15m","countback":200}` + "\n")
	sb.WriteString(`- add_indicator: {"type":"rsi"|"macd"|"moving-average"|"exponential-ma"|"bollinger-bands"|"atr"|"vwap"|"obv"|"supertrend"|"ichimoku-cloud"|"vpvr"|"pivot-points"}` + "\n")
	sb.WriteString(`- remove_indicator: {"type":"rsi"}` + "\n")
	sb.WriteString(`- add_drawing: {"type":"hline"|"trendline"|"box","anchors":[{"time":1700000000000,"price":92000}]}` + "\n")
	sb.WriteString(`- clear_drawings: {}` + "\n")
	sb.WriteString(`- set_range: {"preset":"1D"|"1W"|"1M"|"3M"|"ALL"}` + "\n")
	sb.WriteString(`- update_watchlist: {"symbols":["BTCUSDT","ETHUSDT"]}` + "\n\n")
	sb.WriteString("Only include commands that genuinely help fulfill the user's request. Use epoch milliseconds for drawing anchor times.\n\n")

	fmt.Fprintf(&sb, "ACTIVE CHART: %s (%s)\n", symbol, timeframe)
	fmt.Fprintf(&sb, "USER REQUEST: %s\n\n", userMsg)

	// Attach live candles & computed indicators
	if h.candleRepo != nil {
		if tf, ok := tfCandle.ParseTimeframe(timeframe); ok {
			candles, err := h.candleRepo.GetHistoryByCountback(ctx, tf, symbol, time.Now().UnixMilli(), 120)
			if err == nil {
				if live, errLive := h.candleRepo.GetLiveCandle(ctx, tf, symbol); errLive == nil && live != nil {
					if len(candles) == 0 || candles[len(candles)-1].T != live.T {
						candles = append(candles, *live)
					} else {
						candles[len(candles)-1] = *live
					}
				}
				if len(candles) > 0 {
					bars := make([]analysis.Bar, 0, len(candles))
					for _, c := range candles {
						o, _ := strconv.ParseFloat(c.O, 64)
						hi, _ := strconv.ParseFloat(c.H, 64)
						lo, _ := strconv.ParseFloat(c.L, 64)
						cl, _ := strconv.ParseFloat(c.C, 64)
						v, _ := strconv.ParseFloat(c.V, 64)
						bars = append(bars, analysis.Bar{Time: c.T, Open: o, High: hi, Low: lo, Close: cl, Volume: v})
					}
					summary := analysis.ComputeSummary(bars, nil)
					if sumBytes, err := json.Marshal(summary); err == nil {
						fmt.Fprintf(&sb, "COMPUTED INDICATORS (%d bars, latest_time=%d, latest_close=%g): %s\n",
							len(bars), bars[len(bars)-1].Time, bars[len(bars)-1].Close, string(sumBytes))
					}
					start := len(bars) - 15
					if start < 0 {
						start = 0
					}
					if recentBytes, err := json.Marshal(bars[start:]); err == nil {
						fmt.Fprintf(&sb, "RECENT 15 BARS (OHLCV): %s\n", string(recentBytes))
					}
				}
			}
		}
	}

	// Attach upcoming high-impact economic events
	if h.eventRepo != nil {
		if events, err := h.eventRepo.List(ctx, 20, 0); err == nil && len(events) > 0 {
			var high []string
			for _, ev := range events {
				if strings.EqualFold(ev.ImpactName, "High") {
					high = append(high, fmt.Sprintf("%s %s (%s): actual=%s forecast=%s prev=%s", ev.Date, ev.Currency, ev.Name, ev.Actual, ev.Forecast, ev.Previous))
					if len(high) >= 5 {
						break
					}
				}
			}
			if len(high) > 0 {
				fmt.Fprintf(&sb, "HIGH-IMPACT MACRO EVENTS: %s\n", strings.Join(high, " | "))
			}
		}
	}

	// Attach top trending tokens
	if h.trendingStore != nil {
		if tokens, err := h.trendingStore.List(ctx, 5, 0); err == nil && len(tokens) > 0 {
			var parts []string
			for _, t := range tokens {
				parts = append(parts, fmt.Sprintf("%s (%s)", t.Symbol, t.Name))
			}
			fmt.Fprintf(&sb, "TOP TRENDING TOKENS: %s\n", strings.Join(parts, ", "))
		}
	}

	// Attach saved chart state summary
	if h.chartStateRepo != nil {
		if st, err := h.chartStateRepo.Get(ctx, userID, symbol); err == nil && st != nil {
			fmt.Fprintf(&sb, "EXISTING DRAWINGS COUNT JSON: %s\n", string(st.Drawings))
		}
	}

	return sb.String()
}

func (h *AIHandler) callGeminiInteractions(ctx context.Context, prompt string) (string, error) {
	reqPayload := map[string]any{
		"model": h.geminiModel,
		"input": prompt,
	}
	bodyBytes, err := json.Marshal(reqPayload)
	if err != nil {
		return "", fmt.Errorf("marshal request: %w", err)
	}

	var lastErr error
	for attempt := 1; attempt <= 2; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, geminiInteractionsURL, bytes.NewReader(bodyBytes))
		if err != nil {
			return "", fmt.Errorf("build request: %w", err)
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-goog-api-key", h.geminiAPIKey)

		resp, err := h.httpClient.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		respBody, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if readErr != nil {
			lastErr = readErr
			continue
		}

		if resp.StatusCode == http.StatusServiceUnavailable || resp.StatusCode == http.StatusTooManyRequests {
			lastErr = fmt.Errorf("status %d: %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
			if attempt < 2 {
				time.Sleep(1500 * time.Millisecond)
				continue
			}
			return "", lastErr
		}
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return "", fmt.Errorf("status %d: %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
		}

		text := extractGeminiText(respBody)
		if text == "" {
			return string(respBody), nil
		}
		return text, nil
	}
	return "", lastErr
}

func extractGeminiText(raw []byte) string {
	var parsed struct {
		Steps []struct {
			Type    string `json:"type"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"steps"`
		OutputText string `json:"output_text"`
		Outputs    []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"outputs"`
		Output []struct {
			Text    string `json:"text"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"output"`
		Candidates []struct {
			Content struct {
				Parts []struct {
					Text string `json:"text"`
				} `json:"parts"`
			} `json:"content"`
		} `json:"candidates"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return ""
	}
	for _, s := range parsed.Steps {
		if s.Type == "model_output" {
			for _, c := range s.Content {
				if strings.TrimSpace(c.Text) != "" {
					return c.Text
				}
			}
		}
	}
	for _, s := range parsed.Steps {
		for _, c := range s.Content {
			if strings.TrimSpace(c.Text) != "" {
				return c.Text
			}
		}
	}
	if strings.TrimSpace(parsed.OutputText) != "" {
		return parsed.OutputText
	}
	for _, o := range parsed.Outputs {
		if strings.TrimSpace(o.Text) != "" {
			return o.Text
		}
	}
	for _, o := range parsed.Output {
		if strings.TrimSpace(o.Text) != "" {
			return o.Text
		}
		for _, c := range o.Content {
			if strings.TrimSpace(c.Text) != "" {
				return c.Text
			}
		}
	}
	for _, cand := range parsed.Candidates {
		for _, p := range cand.Content.Parts {
			if strings.TrimSpace(p.Text) != "" {
				return p.Text
			}
		}
	}
	return ""
}

func parseAIResponse(rawText string) (string, []DispatchedCommand) {
	cleaned := strings.TrimSpace(rawText)
	if strings.HasPrefix(cleaned, "```") {
		if idx := strings.Index(cleaned, "\n"); idx >= 0 {
			cleaned = cleaned[idx+1:]
		}
		if endIdx := strings.LastIndex(cleaned, "```"); endIdx >= 0 {
			cleaned = cleaned[:endIdx]
		}
		cleaned = strings.TrimSpace(cleaned)
	}

	var envelope struct {
		Analysis string              `json:"analysis"`
		Commands []DispatchedCommand `json:"commands"`
	}
	if err := json.Unmarshal([]byte(cleaned), &envelope); err == nil && (envelope.Analysis != "" || len(envelope.Commands) > 0) {
		return envelope.Analysis, envelope.Commands
	}
	return rawText, nil
}
