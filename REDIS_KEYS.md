# Redis Keys & Value Reference

Simple reference of every key stored in Redis by this application.

## Summary Table

| Key | Redis Type | Value Format | TTL | Source |
| :--- | :--- | :--- | :--- | :--- |
| `binance:candle:<symbol>` | `STRING` | JSON object (`RedisCandlePayload`) | None (`0`) | [candle_store.go](internal/storage/redis/candle_store.go) |
| `binance:candle:<tf>:<symbol>` | `STRING` | JSON object (`TimeframeCandle`) | None (`0`) | [processor.go](internal/processing/candle/processor.go) |
| `sub:user:<userID>` | `STRING` | JSON object (`CachedSubscription`) | `SUBSCRIPTION_CACHE_TTL` (default `15m`) | [subscription_store.go](internal/storage/redis/subscription_store.go) |
| `binance:trending:gainers_losers` | `STRING` | JSON array (`[]TrendingToken`) | None (`0`) | [trending_store.go](internal/storage/redis/trending_store.go) |
| `binance:trending:tokens` | `HASH` | Field: `<id>` → JSON object (`TrendingToken`) | None (`0`) | [trending_store.go](internal/storage/redis/trending_store.go) |

---

## Key Details

### 1. `binance:candle:<symbol>`
- **Redis Type:** `STRING`
- **Example Key:** `binance:candle:BTCUSDT`, `binance:candle:BTCUSDT_FUTURES`
- **TTL:** None
- **Value (JSON):**
```json
{
  "symbol": "BTCUSDT",
  "market": "spot",
  "o": "95000.10",
  "h": "95120.00",
  "l": "94980.00",
  "c": "95050.50",
  "v": "12.345",
  "openTime": 1733245200000,
  "closeTime": 1733245259999,
  "isClosed": false
}
```

### 2. `binance:candle:<tf>:<symbol>`
- **Redis Type:** `STRING`
- **Supported `<tf>`:** `1m`, `5m`, `15m`, `30m`, `60m`, `240m`, `1d`, `1w`, `1M`
- **Example Key:** `binance:candle:15m:BTCUSDT`
- **TTL:** None
- **Value (JSON):**
```json
{
  "symbol": "BTCUSDT",
  "o": "95000.10",
  "h": "95120.00",
  "l": "94980.00",
  "c": "95050.50",
  "v": "45.678",
  "t": 1733245200000
}
```

### 3. `sub:user:<userID>`
- **Redis Type:** `STRING`
- **Example Key:** `sub:user:42`
- **TTL:** `SUBSCRIPTION_CACHE_TTL` (default `15m`, invalidated on subscribe/cancel)
- **Value (JSON):**
```json
{
  "user_id": 42,
  "is_active": true,
  "package_id": 2,
  "package_name": "Pro",
  "expires_at": "2026-12-31T23:59:59Z"
}
```

### 4. `binance:trending:gainers_losers`
- **Redis Type:** `STRING`
- **TTL:** None (refreshed every `TRENDING_INGESTION_INTERVAL`, default `15m`)
- **Value (JSON):** Ordered JSON array of the latest `TrendingToken` objects (sorted by `rank_position` ascending):
```json
[
  {
    "id": 41935,
    "name": "GTA6CAT (thegta6cat.com)",
    "symbol": "GATO",
    "slug": "gta6cat",
    "is_active": 1,
    "infinite_supply": false,
    "is_fiat": 0,
    "circulating_supply": 986932387.917903,
    "total_supply": 986932387.917903,
    "max_supply": 986937761,
    "date_added": "2026-08-27T21:15:04Z",
    "num_market_pairs": 9,
    "cmc_rank": 1895,
    "last_updated": "2026-12-02T19:29:33.12Z",
    "tvl_ratio": null,
    "platform": {
      "id": 5426,
      "slug": "solana",
      "name": "Solana",
      "symbol": "SOL",
      "token_address": "HsprHxBRgiVaQdRf3TnKNuZZtaX9JUSPgMFdAkk6pump"
    },
    "self_reported_circulating_supply": 986937761,
    "self_reported_market_cap": 913742.956412157,
    "unlocked_circulating_supply": null,
    "unlocked_market_cap": null,
    "minted_market_cap": 913737.98,
    "quote_usd": {
      "price": 0.000925836453441928,
      "volume_24h": 244249.512275132,
      "cex_volume_24h": 84765.5114769554,
      "dex_volume_24h": 159484.000798176,
      "volume_change_24h": 122.209601272803,
      "percent_change_1h": -9.184414291092,
      "percent_change_24h": -31.043127501554,
      "percent_change_7d": -27.195678832481,
      "percent_change_30d": -91.575799113966,
      "percent_change_60d": -41.674792782193,
      "percent_change_90d": -53.099612103663,
      "market_cap": 913737.981816885,
      "market_cap_dominance": 0,
      "fully_diluted_market_cap": 913742.96,
      "tvl": null,
      "last_updated": "2026-12-02T19:29:33.12Z"
    },
    "tags": ["memes", "solana-ecosystem", "pump-fun-ecosystem"],
    "rank_position": 1,
    "fetched_at": "2026-12-03T17:15:00Z"
  }
]
```

### 5. `binance:trending:tokens`
- **Redis Type:** `HASH`
- **TTL:** None (rebuilt atomically with `binance:trending:gainers_losers`)
- **Fields & Values:**
  - **Field:** CoinMarketCap token ID as string (e.g. `"41935"`)
  - **Value:** Single `TrendingToken` JSON object (same shape as one element in `binance:trending:gainers_losers`)
