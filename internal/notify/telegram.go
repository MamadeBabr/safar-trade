// Package notify provides an optional, fire-and-forget client for the standalone
// telegram-gateway service. Errors, timeouts, and panics are contained here so they
// never affect the rest of the application.
package notify

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"strings"
	"time"
)

// TelegramClient calls the standalone telegram-gateway HTTP API.
// A nil client or empty baseURL acts as a safe no-op.
type TelegramClient struct {
	baseURL       string
	token         string
	defaultChatID string
	httpClient    *http.Client
	logger        *slog.Logger
}

// NewTelegramClient creates a client pointing at baseURL (e.g. "http://localhost:5010").
// When baseURL is empty, all calls are safely ignored.
func NewTelegramClient(baseURL, token, defaultChatID string, logger *slog.Logger) *TelegramClient {
	return &TelegramClient{
		baseURL:       strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		token:         strings.TrimSpace(token),
		defaultChatID: strings.TrimSpace(defaultChatID),
		httpClient:    &http.Client{Timeout: 5 * time.Second},
		logger:        logger,
	}
}

// Enabled reports whether the gateway URL is configured.
func (c *TelegramClient) Enabled() bool {
	return c != nil && c.baseURL != ""
}

// SendTextAsync dispatches a text message in a detached goroutine so callers never block or fail.
func (c *TelegramClient) SendTextAsync(chatID, text string) {
	if !c.Enabled() {
		return
	}
	go func() {
		defer func() {
			if rec := recover(); rec != nil && c.logger != nil {
				c.logger.Warn("telegram notify panic recovered", slog.Any("panic", rec))
			}
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := c.SendText(ctx, chatID, text); err != nil && c.logger != nil {
			c.logger.Warn("telegram send text failed", slog.Any("error", err))
		}
	}()
}

// SendPNGAsync dispatches a PNG image in a detached goroutine so callers never block or fail.
func (c *TelegramClient) SendPNGAsync(chatID, caption, filename string, png []byte) {
	if !c.Enabled() {
		return
	}
	data := bytes.Clone(png)
	go func() {
		defer func() {
			if rec := recover(); rec != nil && c.logger != nil {
				c.logger.Warn("telegram notify panic recovered", slog.Any("panic", rec))
			}
		}()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := c.SendPNG(ctx, chatID, caption, filename, data); err != nil && c.logger != nil {
			c.logger.Warn("telegram send png failed", slog.Any("error", err))
		}
	}()
}

// SendText sends a text message synchronously to the gateway.
func (c *TelegramClient) SendText(ctx context.Context, chatID, text string) error {
	if !c.Enabled() {
		return nil
	}
	if strings.TrimSpace(chatID) == "" {
		chatID = c.defaultChatID
	}
	body, err := json.Marshal(map[string]string{
		"chat_id": chatID,
		"text":    text,
	})
	if err != nil {
		return err
	}
	return c.post(ctx, "/send/text", "application/json", bytes.NewReader(body))
}

// SendPNG sends raw PNG bytes synchronously to the gateway via multipart upload.
func (c *TelegramClient) SendPNG(ctx context.Context, chatID, caption, filename string, png []byte) error {
	if !c.Enabled() {
		return nil
	}
	if strings.TrimSpace(chatID) == "" {
		chatID = c.defaultChatID
	}
	if strings.TrimSpace(filename) == "" {
		filename = "image.png"
	}

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	if chatID != "" {
		_ = mw.WriteField("chat_id", chatID)
	}
	if caption != "" {
		_ = mw.WriteField("caption", caption)
	}
	part, err := mw.CreateFormFile("image", filename)
	if err != nil {
		return err
	}
	if _, err := part.Write(png); err != nil {
		return err
	}
	if err := mw.Close(); err != nil {
		return err
	}

	return c.post(ctx, "/send/png", mw.FormDataContentType(), &buf)
}

func (c *TelegramClient) post(ctx context.Context, path, contentType string, body io.Reader) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", contentType)
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 400 {
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("telegram gateway returned %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}
