package notify

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTelegramClientNoOpWhenDisabled(t *testing.T) {
	c := NewTelegramClient("", "", "", nil)
	if c.Enabled() {
		t.Fatal("expected disabled client")
	}
	if err := c.SendText(context.Background(), "123", "hi"); err != nil {
		t.Fatalf("expected nil error on disabled SendText, got %v", err)
	}
	if err := c.SendPNG(context.Background(), "123", "cap", "a.png", []byte("x")); err != nil {
		t.Fatalf("expected nil error on disabled SendPNG, got %v", err)
	}
	c.SendTextAsync("123", "hi")
	c.SendPNGAsync("123", "cap", "a.png", []byte("x"))
}

func TestTelegramClientSendTextAndPNG(t *testing.T) {
	var authHeader string
	var lastPath string
	var textPayload map[string]string
	var pngCaption string

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		authHeader = r.Header.Get("Authorization")
		lastPath = r.URL.Path
		if r.URL.Path == "/send/text" {
			_ = json.NewDecoder(r.Body).Decode(&textPayload)
		} else if r.URL.Path == "/send/png" {
			_ = r.ParseMultipartForm(1 << 20)
			pngCaption = r.FormValue("caption")
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	c := NewTelegramClient(srv.URL, "tok", "default-id", logger)

	if err := c.SendText(context.Background(), "", "hello"); err != nil {
		t.Fatalf("SendText failed: %v", err)
	}
	if authHeader != "Bearer tok" {
		t.Fatalf("unexpected auth header: %q", authHeader)
	}
	if lastPath != "/send/text" || textPayload["chat_id"] != "default-id" || textPayload["text"] != "hello" {
		t.Fatalf("unexpected text payload: path=%s body=%#v", lastPath, textPayload)
	}

	if err := c.SendPNG(context.Background(), "42", "chart", "c.png", []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}); err != nil {
		t.Fatalf("SendPNG failed: %v", err)
	}
	if lastPath != "/send/png" || pngCaption != "chart" {
		t.Fatalf("unexpected png request: path=%s caption=%q", lastPath, pngCaption)
	}
}

func TestTelegramClientReturnsErrorOnFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"ok":false,"error":"boom"}`))
	}))
	defer srv.Close()

	c := NewTelegramClient(srv.URL, "", "1", nil)
	err := c.SendText(context.Background(), "", "hi")
	if err == nil || !strings.Contains(err.Error(), "502") {
		t.Fatalf("expected 502 error, got %v", err)
	}
}
