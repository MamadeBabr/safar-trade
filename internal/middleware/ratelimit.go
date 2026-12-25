package middleware

import (
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

type rateWindow struct {
	count   int
	resetAt time.Time
}

// RateLimiter tracks per-client request counts within a fixed time window in memory.
type RateLimiter struct {
	mu      sync.Mutex
	limit   int
	window  time.Duration
	clients map[string]*rateWindow
	now     func() time.Time
}

// NewRateLimiter creates an in-memory fixed-window rate limiter.
func NewRateLimiter(limit int, window time.Duration) *RateLimiter {
	if limit <= 0 {
		limit = 5
	}
	if window <= 0 {
		window = time.Minute
	}
	return &RateLimiter{
		limit:   limit,
		window:  window,
		clients: make(map[string]*rateWindow),
		now:     time.Now,
	}
}

// Allow checks and records a request against the given key (e.g. IP address or user ID).
func (rl *RateLimiter) Allow(key string) (allowed bool, remaining int, retryAfter time.Duration) {
	return rl.allow(key)
}

func (rl *RateLimiter) allow(key string) (allowed bool, remaining int, retryAfter time.Duration) {
	now := rl.now()

	rl.mu.Lock()
	defer rl.mu.Unlock()

	// Lazy prune expired entries occasionally to keep memory bounded without spawning goroutines.
	if len(rl.clients) > 1000 {
		for k, v := range rl.clients {
			if !now.Before(v.resetAt) {
				delete(rl.clients, k)
			}
		}
	}

	w, exists := rl.clients[key]
	if !exists || !now.Before(w.resetAt) {
		rl.clients[key] = &rateWindow{
			count:   1,
			resetAt: now.Add(rl.window),
		}
		return true, rl.limit - 1, 0
	}

	if w.count >= rl.limit {
		return false, 0, w.resetAt.Sub(now)
	}

	w.count++
	return true, rl.limit - w.count, 0
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		first := strings.TrimSpace(strings.Split(xff, ",")[0])
		if first != "" {
			return first
		}
	}
	if host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr)); err == nil && host != "" {
		return host
	}
	if r.RemoteAddr != "" {
		return r.RemoteAddr
	}
	return "unknown"
}

// Middleware returns an HTTP middleware that rate-limits AI API requests (/api/v1/ai/*).
func (rl *RateLimiter) Middleware() func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			path := r.URL.Path
			// Only rate-limit AI endpoints; leave all other API routes, WebSockets, and static assets untouched.
			if !strings.HasPrefix(path, "/api/v1/ai/") || r.Method == http.MethodOptions {
				next.ServeHTTP(w, r)
				return
			}

			key := clientIP(r)
			allowed, remaining, retryAfter := rl.allow(key)

			w.Header().Set("X-RateLimit-Limit", strconv.Itoa(rl.limit))
			w.Header().Set("X-RateLimit-Remaining", strconv.Itoa(remaining))

			if !allowed {
				retrySec := int(retryAfter.Seconds())
				if retrySec < 1 {
					retrySec = 1
				}
				w.Header().Set("Retry-After", strconv.Itoa(retrySec))
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(http.StatusTooManyRequests)
				_ = json.NewEncoder(w).Encode(map[string]any{
					"error":       "rate limit exceeded: maximum " + strconv.Itoa(rl.limit) + " requests per minute",
					"retry_after": retrySec,
				})
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}
