package trending

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"time"

	"github.com/hossen/safar-trade/internal/model"
	redisStore "github.com/hossen/safar-trade/internal/storage/redis"
)

// Ingester coordinates fetching, parsing, and persisting Binance trending gainers-losers data.
type Ingester interface {
	Ingest(ctx context.Context) (*model.TrendingIngestionResult, error)
}

type ingester struct {
	client   Client
	store    redisStore.TrendingStore
	logger   *slog.Logger
	jsonPath string
}

var _ Ingester = (*ingester)(nil)

// NewIngester initializes a trending Ingester instance backed by Redis storage.
func NewIngester(client Client, store redisStore.TrendingStore, logger *slog.Logger, jsonPath string) Ingester {
	return &ingester{
		client:   client,
		store:    store,
		logger:   logger,
		jsonPath: jsonPath,
	}
}

func (ing *ingester) Ingest(ctx context.Context) (*model.TrendingIngestionResult, error) {
	start := time.Now()

	rawTokens, err := ing.client.FetchTrending(ctx)
	if err != nil {
		return nil, fmt.Errorf("trending ingestion fetch failed: %w", err)
	}

	fetchedAt := time.Now().UTC()
	tokensToSave := make([]model.TrendingToken, 0, len(rawTokens))

	for i, raw := range rawTokens {
		if raw.ID <= 0 {
			ing.logger.WarnContext(ctx, "skipping trending token with invalid id",
				slog.Int64("id", raw.ID),
				slog.String("symbol", raw.Symbol),
			)
			continue
		}

		tags := raw.Tags
		if tags == nil {
			tags = []string{}
		}

		token := model.TrendingToken{
			ID:                            raw.ID,
			Name:                          raw.Name,
			Symbol:                        raw.Symbol,
			Slug:                          raw.Slug,
			IsActive:                      raw.IsActive,
			InfiniteSupply:                raw.InfiniteSupply,
			IsFiat:                        raw.IsFiat,
			CirculatingSupply:             raw.CirculatingSupply,
			TotalSupply:                   raw.TotalSupply,
			MaxSupply:                     raw.MaxSupply,
			DateAdded:                     parseOptionalTime(raw.DateAdded),
			NumMarketPairs:                raw.NumMarketPairs,
			CMCRank:                       raw.CMCRank,
			LastUpdated:                   parseOptionalTime(raw.LastUpdated),
			TVLRatio:                      raw.TVLRatio,
			SelfReportedCirculatingSupply: raw.SelfReportedCirculatingSupply,
			SelfReportedMarketCap:         raw.SelfReportedMarketCap,
			UnlockedCirculatingSupply:     raw.UnlockedCirculatingSupply,
			UnlockedMarketCap:             raw.UnlockedMarketCap,
			MintedMarketCap:               raw.MintedMarketCap,
			Tags:                          tags,
			RankPosition:                  i + 1,
			FetchedAt:                     fetchedAt,
		}

		if raw.Platform != nil {
			token.Platform = &model.TrendingPlatform{
				ID:           raw.Platform.ID,
				Slug:         raw.Platform.Slug,
				Name:         raw.Platform.Name,
				Symbol:       raw.Platform.Symbol,
				TokenAddress: raw.Platform.TokenAddress,
			}
		}

		if raw.Quote.USD != nil {
			q := raw.Quote.USD
			token.QuoteUSD = &model.TrendingQuoteUSD{
				Price:                 q.Price,
				Volume24h:             q.Volume24h,
				CexVolume24h:          q.CexVolume24h,
				DexVolume24h:          q.DexVolume24h,
				VolumeChange24h:       q.VolumeChange24h,
				PercentChange1h:       q.PercentChange1h,
				PercentChange24h:      q.PercentChange24h,
				PercentChange7d:       q.PercentChange7d,
				PercentChange30d:      q.PercentChange30d,
				PercentChange60d:      q.PercentChange60d,
				PercentChange90d:      q.PercentChange90d,
				MarketCap:             q.MarketCap,
				MarketCapDominance:    q.MarketCapDominance,
				FullyDilutedMarketCap: q.FullyDilutedMarketCap,
				TVL:                   q.TVL,
				LastUpdated:           parseOptionalTime(q.LastUpdated),
			}
		}

		tokensToSave = append(tokensToSave, token)
	}

	// Write local JSON fallback first so data is preserved even if Redis is offline.
	var jsonSaved bool
	if ing.jsonPath != "" {
		if err := writeJSONFile(ing.jsonPath, tokensToSave); err != nil {
			ing.logger.WarnContext(ctx, "failed to write local trending JSON fallback", slog.Any("error", err))
		} else {
			jsonSaved = true
			ing.logger.InfoContext(ctx, "saved trending fallback to JSON", slog.String("path", ing.jsonPath))
		}
	}

	savedCount, storeErr := ing.store.SaveAll(ctx, tokensToSave)
	duration := time.Since(start)

	if storeErr != nil {
		ing.logger.WarnContext(ctx, "redis unavailable for trending tokens, relying on json fallback",
			slog.Any("redis_error", storeErr),
			slog.Bool("json_saved", jsonSaved),
		)

		if jsonSaved {
			return &model.TrendingIngestionResult{
				Status:      "degraded (saved to json fallback, redis unavailable)",
				TotalTokens: len(tokensToSave),
				Saved:       0,
				DurationMs:  duration.Milliseconds(),
			}, nil
		}

		return nil, fmt.Errorf("failed to save trending tokens to redis (%v) and json fallback failed", storeErr)
	}

	result := &model.TrendingIngestionResult{
		Status:      "success",
		TotalTokens: len(tokensToSave),
		Saved:       savedCount,
		DurationMs:  duration.Milliseconds(),
	}

	ing.logger.InfoContext(ctx, "binance trending ingestion completed",
		slog.Int("tokens", result.TotalTokens),
		slog.Int("saved", result.Saved),
		slog.Duration("duration", duration),
	)

	return result, nil
}

func parseOptionalTime(raw string) *time.Time {
	if raw == "" {
		return nil
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if parsed, err := time.Parse(layout, raw); err == nil {
			t := parsed.UTC()
			return &t
		}
	}
	return nil
}

func writeJSONFile(filePath string, data any) error {
	bytes, err := json.MarshalIndent(data, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filePath, bytes, 0644)
}

// ReadTokensFromJSON reads trending tokens from the fallback JSON file with pagination.
func ReadTokensFromJSON(filePath string, limit, offset int32) ([]model.TrendingToken, error) {
	bytes, err := os.ReadFile(filePath)
	if err != nil {
		return nil, err
	}

	var tokens []model.TrendingToken
	if err := json.Unmarshal(bytes, &tokens); err != nil {
		return nil, err
	}

	total := int32(len(tokens))
	if offset < 0 {
		offset = 0
	}
	if offset >= total {
		return []model.TrendingToken{}, nil
	}

	end := offset + limit
	if limit <= 0 || end > total {
		end = total
	}

	return tokens[offset:end], nil
}
