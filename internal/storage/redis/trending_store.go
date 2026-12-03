package redis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"

	"github.com/hossen/safar-trade/internal/model"
)

const (
	trendingListKey = "binance:trending:gainers_losers"
	trendingHashKey = "binance:trending:tokens"
)

// ErrNotFound is returned when a requested item does not exist in Redis.
var ErrNotFound = errors.New("resource not found in redis")

// TrendingStore defines Redis persistence operations for trending gainers-losers tokens.
type TrendingStore interface {
	SaveAll(ctx context.Context, tokens []model.TrendingToken) (int, error)
	List(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error)
	GetByID(ctx context.Context, id int64) (*model.TrendingToken, error)
}

type redisTrendingStore struct {
	client *redis.Client
	ttl    time.Duration
}

var _ TrendingStore = (*redisTrendingStore)(nil)

// NewTrendingStore creates a new Redis-backed TrendingStore.
func NewTrendingStore(client *redis.Client, ttl time.Duration) TrendingStore {
	return &redisTrendingStore{
		client: client,
		ttl:    ttl,
	}
}

// SaveAll atomically replaces the trending gainers-losers list and ID index in Redis.
func (s *redisTrendingStore) SaveAll(ctx context.Context, tokens []model.TrendingToken) (int, error) {
	if s.client == nil {
		return 0, errors.New("redis client is not initialized")
	}

	if tokens == nil {
		tokens = []model.TrendingToken{}
	}

	listBytes, err := json.Marshal(tokens)
	if err != nil {
		return 0, fmt.Errorf("failed to marshal trending tokens list: %w", err)
	}

	hashFields := make(map[string]any, len(tokens))
	for _, tok := range tokens {
		tokBytes, err := json.Marshal(tok)
		if err != nil {
			return 0, fmt.Errorf("failed to marshal trending token %d: %w", tok.ID, err)
		}
		hashFields[strconv.FormatInt(tok.ID, 10)] = tokBytes
	}

	pipe := s.client.TxPipeline()
	pipe.Set(ctx, trendingListKey, listBytes, s.ttl)
	pipe.Del(ctx, trendingHashKey)
	if len(hashFields) > 0 {
		pipe.HSet(ctx, trendingHashKey, hashFields)
		if s.ttl > 0 {
			pipe.Expire(ctx, trendingHashKey, s.ttl)
		}
	}

	if _, err := pipe.Exec(ctx); err != nil {
		return 0, fmt.Errorf("failed to store trending tokens in redis: %w", err)
	}

	return len(tokens), nil
}

// List retrieves the latest trending tokens from Redis with pagination.
func (s *redisTrendingStore) List(ctx context.Context, limit, offset int32) ([]model.TrendingToken, error) {
	if s.client == nil {
		return nil, errors.New("redis client is not initialized")
	}

	val, err := s.client.Get(ctx, trendingListKey).Bytes()
	if err != nil {
		if errors.Is(err, redis.Nil) {
			return []model.TrendingToken{}, nil
		}
		return nil, fmt.Errorf("failed to read trending tokens from redis: %w", err)
	}

	var tokens []model.TrendingToken
	if err := json.Unmarshal(val, &tokens); err != nil {
		return nil, fmt.Errorf("failed to unmarshal trending tokens from redis: %w", err)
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

// GetByID fetches a single trending token from the Redis hash index by CMC ID.
func (s *redisTrendingStore) GetByID(ctx context.Context, id int64) (*model.TrendingToken, error) {
	if s.client == nil {
		return nil, errors.New("redis client is not initialized")
	}

	val, err := s.client.HGet(ctx, trendingHashKey, strconv.FormatInt(id, 10)).Bytes()
	if err != nil {
		if errors.Is(err, redis.Nil) {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("failed to read trending token %d from redis: %w", id, err)
	}

	var token model.TrendingToken
	if err := json.Unmarshal(val, &token); err != nil {
		return nil, fmt.Errorf("failed to unmarshal trending token %d: %w", id, err)
	}

	return &token, nil
}
