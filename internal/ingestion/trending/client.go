package trending

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"time"

	http "github.com/bogdanfinn/fhttp"
	tls_client "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"

	"github.com/hossen/safar-trade/internal/model"
)

const (
	// DefaultAPIURL is the Binance CMC trending gainers-losers public endpoint.
	DefaultAPIURL = "https://www.binance.com/bapi/composite/v1/public/promo/cmc/cryptocurrency/trending/gainers-losers?time_period=24h&limit=50&sort_dir=asc"

	binanceRefererHeader = "https://www.binance.com/en/markets/overview"
	chromeUserAgent      = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

// Client defines the contract for fetching raw trending gainers-losers data.
type Client interface {
	FetchTrending(ctx context.Context) ([]model.RawTrendingToken, error)
}

type tlsTrendingClient struct {
	httpClient tls_client.HttpClient
	apiURL     string
	logger     *slog.Logger
	maxRetries int
	retryDelay time.Duration
}

var _ Client = (*tlsTrendingClient)(nil)

// NewClient creates a new Binance trending client using TLS fingerprint impersonation.
func NewClient(apiURL string, logger *slog.Logger) (Client, error) {
	return NewClientWithOptions(apiURL, 5*time.Second, logger)
}

// NewClientWithOptions creates a Binance trending client with configurable retry backoff.
func NewClientWithOptions(apiURL string, retryDelay time.Duration, logger *slog.Logger) (Client, error) {
	if apiURL == "" {
		apiURL = DefaultAPIURL
	}
	if retryDelay < 0 {
		retryDelay = 0
	}

	jar := tls_client.NewCookieJar()
	options := []tls_client.HttpClientOption{
		tls_client.WithTimeoutSeconds(30),
		tls_client.WithClientProfile(profiles.Chrome_120),
		tls_client.WithInsecureSkipVerify(),
		tls_client.WithCookieJar(jar),
	}

	httpClient, err := tls_client.NewHttpClient(tls_client.NewNoopLogger(), options...)
	if err != nil {
		return nil, fmt.Errorf("failed to initialize trending TLS client: %w", err)
	}

	return &tlsTrendingClient{
		httpClient: httpClient,
		apiURL:     apiURL,
		logger:     logger,
		maxRetries: 3,
		retryDelay: retryDelay,
	}, nil
}

func (c *tlsTrendingClient) FetchTrending(ctx context.Context) ([]model.RawTrendingToken, error) {
	var lastErr error

	for attempt := 1; attempt <= c.maxRetries; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}

		c.logger.InfoContext(ctx, "fetching binance trending gainers-losers data",
			slog.Int("attempt", attempt),
			slog.String("url", c.apiURL),
		)

		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.apiURL, nil)
		if err != nil {
			return nil, fmt.Errorf("failed to create http request: %w", err)
		}

		req.Header.Set("Accept", "application/json, text/plain, */*")
		req.Header.Set("Accept-Language", "en-US,en;q=0.9")
		req.Header.Set("Referer", binanceRefererHeader)
		req.Header.Set("User-Agent", chromeUserAgent)

		resp, err := c.httpClient.Do(req)
		if err != nil {
			lastErr = fmt.Errorf("request attempt %d failed: %w", attempt, err)
			c.logger.WarnContext(ctx, "binance trending request error",
				slog.Int("attempt", attempt),
				slog.Any("error", err),
			)
			if err := c.waitRetry(ctx, attempt); err != nil {
				return nil, err
			}
			continue
		}

		respBody, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()

		if readErr != nil {
			lastErr = fmt.Errorf("failed to read response body: %w", readErr)
			if err := c.waitRetry(ctx, attempt); err != nil {
				return nil, err
			}
			continue
		}

		if resp.StatusCode != http.StatusOK {
			lastErr = fmt.Errorf("binance trending returned non-200 status: %d, body: %s", resp.StatusCode, string(respBody))
			c.logger.WarnContext(ctx, "binance trending non-200 status",
				slog.Int("status", resp.StatusCode),
				slog.Int("attempt", attempt),
			)
			if err := c.waitRetry(ctx, attempt); err != nil {
				return nil, err
			}
			continue
		}

		var apiResp model.BinanceTrendingResponse
		if err := json.Unmarshal(respBody, &apiResp); err != nil {
			return nil, fmt.Errorf("failed to unmarshal binance trending response: %w", err)
		}

		if apiResp.Code != "000000" {
			msg := ""
			if apiResp.Message != nil {
				msg = *apiResp.Message
			}
			return nil, fmt.Errorf("binance trending API returned error code %q: %s", apiResp.Code, msg)
		}

		tokens := apiResp.Data.Body.Data
		c.logger.InfoContext(ctx, "binance trending data successfully fetched",
			slog.Int("tokens_count", len(tokens)),
		)

		return tokens, nil
	}

	return nil, fmt.Errorf("all %d attempts failed: %w", c.maxRetries, lastErr)
}

func (c *tlsTrendingClient) waitRetry(ctx context.Context, attempt int) error {
	if attempt >= c.maxRetries || c.retryDelay <= 0 {
		return nil
	}
	timer := time.NewTimer(c.retryDelay)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}
