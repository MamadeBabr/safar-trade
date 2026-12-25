package forexfactory

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	http "github.com/bogdanfinn/fhttp"
	tls_client "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"

	"github.com/hossen/safar-trade/internal/model"
)

const (
	tradingViewEventsAPIURL = "https://economic-calendar.tradingview.com/events"
	tradingViewCountries    = "AR,AU,BR,CA,CN,FR,DE,IN,ID,IT,JP,KR,MX,RU,SA,ZA,TR,GB,US,EU"
	tradingViewOrigin       = "https://www.tradingview.com"
	tradingViewReferer      = "https://www.tradingview.com/"
	tradingViewUserAgent    = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36"
)

// Client defines the contract for fetching raw economic calendar data.
type Client interface {
	FetchDays(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error)
}

type tradingViewClient struct {
	httpClient tls_client.HttpClient
	logger     *slog.Logger
	maxRetries int
	retryDelay time.Duration
}

// Compile-time interface assertion
var _ Client = (*tradingViewClient)(nil)

type tradingViewResponse struct {
	Status string             `json:"status"`
	Result []tradingViewEvent `json:"result"`
}

type tradingViewEvent struct {
	ID         json.RawMessage `json:"id"`
	Title      string          `json:"title"`
	Country    string          `json:"country"`
	Currency   string          `json:"currency"`
	SourceURL  string          `json:"source_url"`
	Actual     *float64        `json:"actual"`
	Previous   *float64        `json:"previous"`
	Forecast   *float64        `json:"forecast"`
	Unit       string          `json:"unit"`
	Scale      string          `json:"scale"`
	Importance int             `json:"importance"`
	Date       string          `json:"date"`
}

// NewClient creates a new economic calendar client backed by TradingView's events API.
func NewClient(logger *slog.Logger) (Client, error) {
	jar := tls_client.NewCookieJar()
	options := []tls_client.HttpClientOption{
		tls_client.WithTimeoutSeconds(30),
		tls_client.WithClientProfile(profiles.Chrome_124),
		tls_client.WithInsecureSkipVerify(),
		tls_client.WithCookieJar(jar),
	}

	httpClient, err := tls_client.NewHttpClient(tls_client.NewNoopLogger(), options...)
	if err != nil {
		return nil, fmt.Errorf("failed to initialize TLS client: %w", err)
	}

	return &tradingViewClient{
		httpClient: httpClient,
		logger:     logger,
		maxRetries: 3,
		retryDelay: 5 * time.Second,
	}, nil
}

func toISOBound(dateStr string, endOfDay bool) string {
	s := strings.TrimSpace(dateStr)
	if s == "" {
		return ""
	}
	if strings.Contains(s, "T") {
		return s
	}
	if t, err := time.Parse("2006-01-02", s); err == nil {
		if endOfDay {
			return t.UTC().Format("2006-01-02") + "T21:00:00.000Z"
		}
		return t.UTC().Format("2006-01-02") + "T20:00:00.000Z"
	}
	return s
}

func buildTradingViewURL(beginDate, endDate string) string {
	params := url.Values{}
	params.Set("from", toISOBound(beginDate, false))
	params.Set("to", toISOBound(endDate, true))
	params.Set("countries", tradingViewCountries)
	return tradingViewEventsAPIURL + "?" + params.Encode()
}

func parseEventID(raw json.RawMessage) string {
	s := strings.TrimSpace(string(raw))
	s = strings.Trim(s, `"`)
	return s
}

func mapImportance(importance int) string {
	switch {
	case importance >= 1:
		return "High"
	case importance == 0:
		return "Medium"
	default:
		return "Low"
	}
}

func formatMetric(val *float64, unit, scale string) string {
	if val == nil {
		return ""
	}
	formatted := strconv.FormatFloat(*val, 'f', -1, 64)
	if scale != "" {
		formatted += scale
	}
	if unit == "%" {
		formatted += "%"
	} else if unit != "" && !strings.Contains(formatted, unit) && scale == "" {
		formatted += unit
	}
	return formatted
}

func mapTradingViewEventsToDays(events []tradingViewEvent) []model.RawDay {
	byDay := make(map[string][]model.RawEvent)

	for _, ev := range events {
		idStr := parseEventID(ev.ID)
		if idStr == "" {
			continue
		}

		var datelineSec int64
		dayKey := ev.Date
		timeLabel := ""

		if parsed, err := time.Parse(time.RFC3339, ev.Date); err == nil {
			parsedUTC := parsed.UTC()
			datelineSec = parsedUTC.Unix()
			dayKey = parsedUTC.Format("2006-01-02")
			timeLabel = parsedUTC.Format("15:04")
		} else if len(ev.Date) >= 10 {
			dayKey = ev.Date[:10]
		}

		raw := model.RawEvent{
			ID:         json.Number(idStr),
			Name:       ev.Title,
			Country:    ev.Country,
			Currency:   ev.Currency,
			ImpactName: mapImportance(ev.Importance),
			Actual:     formatMetric(ev.Actual, ev.Unit, ev.Scale),
			Previous:   formatMetric(ev.Previous, ev.Unit, ev.Scale),
			Forecast:   formatMetric(ev.Forecast, ev.Unit, ev.Scale),
			Date:       ev.Date,
			URL:        ev.SourceURL,
			TimeLabel:  timeLabel,
			Dateline:   json.Number(strconv.FormatInt(datelineSec, 10)),
		}
		byDay[dayKey] = append(byDay[dayKey], raw)
	}

	keys := make([]string, 0, len(byDay))
	for k := range byDay {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	days := make([]model.RawDay, 0, len(keys))
	for _, k := range keys {
		days = append(days, model.RawDay{
			Date:   k,
			Events: byDay[k],
		})
	}
	return days
}

func (c *tradingViewClient) FetchDays(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
	reqURL := buildTradingViewURL(beginDate, endDate)
	var lastErr error

	for attempt := 1; attempt <= c.maxRetries; attempt++ {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}

		c.logger.InfoContext(ctx, "fetching tradingview economic calendar data",
			slog.Int("attempt", attempt),
			slog.String("begin_date", beginDate),
			slog.String("end_date", endDate),
		)

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
		if err != nil {
			return nil, fmt.Errorf("failed to create http request: %w", err)
		}

		req.Header.Set("accept", "application/json")
		req.Header.Set("accept-language", "en-GB,en-AU;q=0.9,en-US;q=0.8,en;q=0.7,ar;q=0.6")
		req.Header.Set("origin", tradingViewOrigin)
		req.Header.Set("priority", "u=1, i")
		req.Header.Set("referer", tradingViewReferer)
		req.Header.Set("sec-ch-ua", `"Google Chrome";v="159", "Not/A)Brand";v="8", "Chromium";v="159"`)
		req.Header.Set("sec-ch-ua-mobile", "?0")
		req.Header.Set("sec-ch-ua-platform", `"Windows"`)
		req.Header.Set("sec-fetch-dest", "empty")
		req.Header.Set("sec-fetch-mode", "cors")
		req.Header.Set("sec-fetch-site", "same-site")
		req.Header.Set("user-agent", tradingViewUserAgent)

		resp, err := c.httpClient.Do(req)
		if err != nil {
			lastErr = fmt.Errorf("request attempt %d failed: %w", attempt, err)
			c.logger.WarnContext(ctx, "tradingview calendar request error",
				slog.Int("attempt", attempt),
				slog.Any("error", err),
			)
			if attempt < c.maxRetries {
				time.Sleep(c.retryDelay)
			}
			continue
		}

		respBody, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()

		if readErr != nil {
			lastErr = fmt.Errorf("failed to read response body: %w", readErr)
			continue
		}

		if resp.StatusCode != http.StatusOK {
			lastErr = fmt.Errorf("tradingview calendar returned non-200 status: %d, body: %s", resp.StatusCode, string(respBody))
			c.logger.WarnContext(ctx, "tradingview calendar non-200 status",
				slog.Int("status", resp.StatusCode),
				slog.Int("attempt", attempt),
			)
			if attempt < c.maxRetries {
				time.Sleep(c.retryDelay)
			}
			continue
		}

		var apiResp tradingViewResponse
		if err := json.Unmarshal(respBody, &apiResp); err != nil {
			return nil, fmt.Errorf("failed to unmarshal tradingview calendar response: %w", err)
		}

		days := mapTradingViewEventsToDays(apiResp.Result)
		c.logger.InfoContext(ctx, "tradingview economic calendar data successfully fetched",
			slog.Int("events_count", len(apiResp.Result)),
			slog.Int("days_count", len(days)),
		)

		return days, nil
	}

	return nil, fmt.Errorf("all %d attempts failed: %w", c.maxRetries, lastErr)
}
