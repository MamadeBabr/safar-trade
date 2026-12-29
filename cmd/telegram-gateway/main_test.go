package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testPNG() []byte {
	// Valid PNG magic header followed by minimal dummy bytes.
	return append([]byte{}, append(pngMagic, 0x00, 0x00, 0x00, 0x0D)...)
}

func newTestGateway(apiBase, authToken, defaultChatID string) *gateway {
	return &gateway{
		botToken:      "secret-bot-token",
		defaultChatID: defaultChatID,
		authToken:     authToken,
		apiBase:       apiBase,
		httpClient:    http.DefaultClient,
		logger:        slog.New(slog.NewTextHandler(io.Discard, nil)),
	}
}

func TestHealth(t *testing.T) {
	gw := newTestGateway("http://127.0.0.1:0", "internal-secret", "")
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	gw.routes().ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
}

func TestSendText(t *testing.T) {
	var gotPath string
	var gotBody map[string]any
	fakeTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":42,"chat":{"id":999}}}`))
	}))
	defer fakeTG.Close()

	gw := newTestGateway(fakeTG.URL, "internal-secret", "111")
	h := gw.routes()

	// Missing auth -> 401
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/send/text", strings.NewReader(`{"text":"hi"}`))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// Explicit chat_id -> 200
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/send/text", strings.NewReader(`{"chat_id":"999","text":"hello","parse_mode":"HTML"}`))
	req.Header.Set("Authorization", "Bearer internal-secret")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	if gotPath != "/botsecret-bot-token/sendMessage" {
		t.Fatalf("unexpected telegram path: %s", gotPath)
	}
	if gotBody["chat_id"] != "999" || gotBody["text"] != "hello" || gotBody["parse_mode"] != "HTML" {
		t.Fatalf("unexpected telegram body: %#v", gotBody)
	}

	// Fallback to default chat_id -> 200
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/send/text", strings.NewReader(`{"text":"default chat"}`))
	req.Header.Set("Authorization", "Bearer internal-secret")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || gotBody["chat_id"] != "111" {
		t.Fatalf("expected default chat_id 111, got code=%d body=%#v", rec.Code, gotBody)
	}

	// Missing chat_id with no default -> 400
	gwNoDefault := newTestGateway(fakeTG.URL, "", "")
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/send/text", strings.NewReader(`{"text":"hi"}`))
	gwNoDefault.routes().ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without chat_id, got %d", rec.Code)
	}
}

func TestSendTextRedactsTokenOnError(t *testing.T) {
	fakeTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"ok":false,"error_code":400,"description":"bad request for secret-bot-token"}`))
	}))
	defer fakeTG.Close()

	gw := newTestGateway(fakeTG.URL, "", "")
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/send/text", strings.NewReader(`{"chat_id":"123","text":"hi"}`))
	gw.routes().ServeHTTP(rec, req)

	if rec.Code != http.StatusBadGateway {
		t.Fatalf("expected 502, got %d", rec.Code)
	}
	if strings.Contains(rec.Body.String(), "secret-bot-token") {
		t.Fatalf("response leaked bot token: %s", rec.Body.String())
	}
}

func TestSendPNGMultipartAndJSON(t *testing.T) {
	var gotPath string
	fakeTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":7,"chat":{"id":555}}}`))
	}))
	defer fakeTG.Close()

	gw := newTestGateway(fakeTG.URL, "", "")
	h := gw.routes()

	// Valid multipart photo -> /sendPhoto
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("chat_id", "555")
	_ = mw.WriteField("caption", "BTCUSDT")
	part, _ := mw.CreateFormFile("image", "chart.png")
	_, _ = part.Write(testPNG())
	_ = mw.Close()

	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/send/png", &buf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for multipart PNG, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.HasSuffix(gotPath, "/sendPhoto") {
		t.Fatalf("expected /sendPhoto, got %s", gotPath)
	}

	// Valid JSON base64 with as_document=true -> /sendDocument
	payload, _ := json.Marshal(map[string]any{
		"chat_id":      "555",
		"image_base64": "data:image/png;base64," + base64.StdEncoding.EncodeToString(testPNG()),
		"as_document":  true,
	})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/send/png", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for JSON PNG, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.HasSuffix(gotPath, "/sendDocument") {
		t.Fatalf("expected /sendDocument, got %s", gotPath)
	}

	// Non-PNG bytes -> 400
	badPayload, _ := json.Marshal(map[string]any{
		"chat_id":      "555",
		"image_base64": base64.StdEncoding.EncodeToString([]byte("not a png")),
	})
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/send/png", bytes.NewReader(badPayload))
	req.Header.Set("Content-Type", "application/json")
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-PNG, got %d", rec.Code)
	}
}
