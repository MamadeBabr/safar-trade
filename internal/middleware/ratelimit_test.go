package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRateLimiter_APILimit(t *testing.T) {
	rl := NewRateLimiter(5, time.Minute)
	fakeNow := time.Date(2026, 12, 25, 18, 0, 0, 0, time.UTC)
	rl.now = func() time.Time { return fakeNow }

	h := rl.Middleware()(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	// First 5 AI API calls succeed
	for i := 1; i <= 5; i++ {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ai/chat", nil)
		req.RemoteAddr = "127.0.0.1:12345"
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("request %d: expected 200, got %d", i, rec.Code)
		}
	}

	// 6th AI call within the same minute is blocked with 429
	req := httptest.NewRequest(http.MethodPost, "/api/v1/ai/command", nil)
	req.RemoteAddr = "127.0.0.1:12345"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429, got %d", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Fatal("expected Retry-After header to be set")
	}

	// Different IP is unaffected
	reqOther := httptest.NewRequest(http.MethodPost, "/api/v1/ai/chat", nil)
	reqOther.RemoteAddr = "10.0.0.2:54321"
	recOther := httptest.NewRecorder()
	h.ServeHTTP(recOther, reqOther)
	if recOther.Code != http.StatusOK {
		t.Fatalf("other IP: expected 200, got %d", recOther.Code)
	}

	// Non-AI routes and WebSocket routes are not rate-limited
	for _, path := range []string{"/", "/app.js", "/healthz", "/api/v1/ws", "/api/v1/data/symbols", "/api/v1/watchlist"} {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.RemoteAddr = "127.0.0.1:12345"
		rc := httptest.NewRecorder()
		h.ServeHTTP(rc, r)
		if rc.Code != http.StatusOK {
			t.Fatalf("path %s: expected 200 (exempt), got %d", path, rc.Code)
		}
	}

	// After 1 minute passes, limit resets
	fakeNow = fakeNow.Add(time.Minute)
	reqAfter := httptest.NewRequest(http.MethodPost, "/api/v1/ai/chat", nil)
	reqAfter.RemoteAddr = "127.0.0.1:12345"
	recAfter := httptest.NewRecorder()
	h.ServeHTTP(recAfter, reqAfter)
	if recAfter.Code != http.StatusOK {
		t.Fatalf("after window reset: expected 200, got %d", recAfter.Code)
	}
}
