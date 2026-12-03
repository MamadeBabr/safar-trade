package model

import "time"

// TrendingPlatform represents the underlying blockchain platform of a trending token (if applicable).
type TrendingPlatform struct {
	ID           int64  `json:"id"`
	Slug         string `json:"slug"`
	Name         string `json:"name"`
	Symbol       string `json:"symbol"`
	TokenAddress string `json:"token_address"`
}

// TrendingQuoteUSD represents the USD market metrics for a trending token.
type TrendingQuoteUSD struct {
	Price                 *float64   `json:"price"`
	Volume24h             *float64   `json:"volume_24h"`
	CexVolume24h          *float64   `json:"cex_volume_24h"`
	DexVolume24h          *float64   `json:"dex_volume_24h"`
	VolumeChange24h       *float64   `json:"volume_change_24h"`
	PercentChange1h       *float64   `json:"percent_change_1h"`
	PercentChange24h      *float64   `json:"percent_change_24h"`
	PercentChange7d       *float64   `json:"percent_change_7d"`
	PercentChange30d      *float64   `json:"percent_change_30d"`
	PercentChange60d      *float64   `json:"percent_change_60d"`
	PercentChange90d      *float64   `json:"percent_change_90d"`
	MarketCap             *float64   `json:"market_cap"`
	MarketCapDominance    *float64   `json:"market_cap_dominance"`
	FullyDilutedMarketCap *float64   `json:"fully_diluted_market_cap"`
	TVL                   *float64   `json:"tvl"`
	LastUpdated           *time.Time `json:"last_updated"`
}

// TrendingToken represents a cryptocurrency trending gainer/loser entry stored in our domain.
type TrendingToken struct {
	ID                            int64             `json:"id"`
	Name                          string            `json:"name"`
	Symbol                        string            `json:"symbol"`
	Slug                          string            `json:"slug"`
	IsActive                      int               `json:"is_active"`
	InfiniteSupply                bool              `json:"infinite_supply"`
	IsFiat                        int               `json:"is_fiat"`
	CirculatingSupply             *float64          `json:"circulating_supply"`
	TotalSupply                   *float64          `json:"total_supply"`
	MaxSupply                     *float64          `json:"max_supply"`
	DateAdded                     *time.Time        `json:"date_added"`
	NumMarketPairs                int               `json:"num_market_pairs"`
	CMCRank                       int               `json:"cmc_rank"`
	LastUpdated                   *time.Time        `json:"last_updated"`
	TVLRatio                      *float64          `json:"tvl_ratio"`
	Platform                      *TrendingPlatform `json:"platform"`
	SelfReportedCirculatingSupply *float64          `json:"self_reported_circulating_supply"`
	SelfReportedMarketCap         *float64          `json:"self_reported_market_cap"`
	UnlockedCirculatingSupply     *float64          `json:"unlocked_circulating_supply"`
	UnlockedMarketCap             *float64          `json:"unlocked_market_cap"`
	MintedMarketCap               *float64          `json:"minted_market_cap"`
	QuoteUSD                      *TrendingQuoteUSD `json:"quote_usd"`
	Tags                          []string          `json:"tags"`
	RankPosition                  int               `json:"rank_position"`
	FetchedAt                     time.Time         `json:"fetched_at"`
}

// BinanceTrendingResponse mirrors the outer envelope of Binance's CMC trending gainers-losers endpoint.
type BinanceTrendingResponse struct {
	Code          string  `json:"code"`
	Message       *string `json:"message"`
	MessageDetail *string `json:"messageDetail"`
	Data          struct {
		Body struct {
			Data []RawTrendingToken `json:"data"`
		} `json:"body"`
	} `json:"data"`
}

// RawTrendingPlatform mirrors the nullable platform object in the Binance CMC API response.
type RawTrendingPlatform struct {
	ID           int64  `json:"id"`
	Slug         string `json:"slug"`
	Name         string `json:"name"`
	Symbol       string `json:"symbol"`
	TokenAddress string `json:"token_address"`
}

// RawTrendingQuoteUSD mirrors the USD quote object inside `quote.USD`.
type RawTrendingQuoteUSD struct {
	Price                 *float64 `json:"price"`
	Volume24h             *float64 `json:"volume_24h"`
	CexVolume24h          *float64 `json:"cex_volume_24h"`
	DexVolume24h          *float64 `json:"dex_volume_24h"`
	VolumeChange24h       *float64 `json:"volume_change_24h"`
	PercentChange1h       *float64 `json:"percent_change_1h"`
	PercentChange24h      *float64 `json:"percent_change_24h"`
	PercentChange7d       *float64 `json:"percent_change_7d"`
	PercentChange30d      *float64 `json:"percent_change_30d"`
	PercentChange60d      *float64 `json:"percent_change_60d"`
	PercentChange90d      *float64 `json:"percent_change_90d"`
	MarketCap             *float64 `json:"market_cap"`
	MarketCapDominance    *float64 `json:"market_cap_dominance"`
	FullyDilutedMarketCap *float64 `json:"fully_diluted_market_cap"`
	TVL                   *float64 `json:"tvl"`
	LastUpdated           string   `json:"last_updated"`
}

// RawTrendingToken mirrors each cryptocurrency item in `data.body.data`.
type RawTrendingToken struct {
	ID                            int64                `json:"id"`
	Name                          string               `json:"name"`
	Symbol                        string               `json:"symbol"`
	Slug                          string               `json:"slug"`
	IsActive                      int                  `json:"is_active"`
	InfiniteSupply                bool                 `json:"infinite_supply"`
	IsFiat                        int                  `json:"is_fiat"`
	CirculatingSupply             *float64             `json:"circulating_supply"`
	TotalSupply                   *float64             `json:"total_supply"`
	MaxSupply                     *float64             `json:"max_supply"`
	DateAdded                     string               `json:"date_added"`
	NumMarketPairs                int                  `json:"num_market_pairs"`
	CMCRank                       int                  `json:"cmc_rank"`
	LastUpdated                   string               `json:"last_updated"`
	TVLRatio                      *float64             `json:"tvl_ratio"`
	Platform                      *RawTrendingPlatform `json:"platform"`
	SelfReportedCirculatingSupply *float64             `json:"self_reported_circulating_supply"`
	SelfReportedMarketCap         *float64             `json:"self_reported_market_cap"`
	UnlockedCirculatingSupply     *float64             `json:"unlocked_circulating_supply"`
	UnlockedMarketCap             *float64             `json:"unlocked_market_cap"`
	MintedMarketCap               *float64             `json:"minted_market_cap"`
	Quote                         struct {
		USD *RawTrendingQuoteUSD `json:"USD"`
	} `json:"quote"`
	Tags []string `json:"tags"`
}

// TrendingIngestionResult summarizes the outcome of a trending gainers-losers ingestion run.
type TrendingIngestionResult struct {
	Status      string `json:"status"`
	TotalTokens int    `json:"total_tokens"`
	Saved       int    `json:"saved"`
	DurationMs  int64  `json:"duration_ms"`
}
