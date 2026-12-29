package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

type authStep int

const (
	stepAwaitEmail authStep = iota + 1
	stepAwaitPassword
)

type authState struct {
	step  authStep
	email string
}

type tgUpdate struct {
	UpdateID int64      `json:"update_id"`
	Message  *tgMessage `json:"message"`
}

type tgMessage struct {
	MessageID int64  `json:"message_id"`
	Text      string `json:"text"`
	Chat      struct {
		ID   int64  `json:"id"`
		Type string `json:"type"`
	} `json:"chat"`
}

type tgUpdatesResponse struct {
	OK          bool       `json:"ok"`
	Description string     `json:"description"`
	Result      []tgUpdate `json:"result"`
}

type authBot struct {
	gw         *gateway
	apiURL     string
	pollClient *http.Client
	mu         sync.Mutex
	pending    map[string]authState
}

func newAuthBot(gw *gateway, apiURL string) *authBot {
	return &authBot{
		gw:         gw,
		apiURL:     strings.TrimRight(strings.TrimSpace(apiURL), "/"),
		pollClient: &http.Client{Timeout: 35 * time.Second},
		pending:    make(map[string]authState),
	}
}

func (b *authBot) start(ctx context.Context) {
	b.registerCommands(ctx)

	var offset int64
	b.gw.logger.Info("telegram bot polling started", slog.String("safar_api_url", b.apiURL))

	for {
		if ctx.Err() != nil {
			return
		}

		updates, err := b.getUpdates(ctx, offset)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			b.gw.logger.Warn("telegram getUpdates failed", slog.String("error", err.Error()))
			select {
			case <-ctx.Done():
				return
			case <-time.After(3 * time.Second):
			}
			continue
		}

		for _, u := range updates {
			if u.UpdateID >= offset {
				offset = u.UpdateID + 1
			}
			if u.Message != nil {
				b.handleMessage(ctx, u.Message)
			}
		}
	}
}

func (b *authBot) registerCommands(ctx context.Context) {
	payload := map[string]any{
		"commands": []map[string]string{
			{"command": "start", "description": "Welcome and instructions"},
			{"command": "login", "description": "Verify your account and link this chat"},
			{"command": "cancel", "description": "Cancel current login prompt"},
		},
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return
	}
	_, _, _ = b.gw.callTelegram(ctx, "setMyCommands", "application/json", bytes.NewReader(body))
}

func (b *authBot) getUpdates(ctx context.Context, offset int64) ([]tgUpdate, error) {
	url := fmt.Sprintf("%s/bot%s/getUpdates?timeout=25&offset=%d", b.gw.apiBase, b.gw.botToken, offset)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}

	resp, err := b.pollClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s", b.gw.redactToken(err.Error()))
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}

	var parsed tgUpdatesResponse
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, err
	}
	if !parsed.OK {
		return nil, fmt.Errorf("%s", b.gw.redactToken(parsed.Description))
	}
	return parsed.Result, nil
}

func (b *authBot) handleMessage(ctx context.Context, msg *tgMessage) {
	if msg.Chat.ID == 0 || msg.Chat.Type != "private" {
		return
	}
	chatID := strconv.FormatInt(msg.Chat.ID, 10)
	text := strings.TrimSpace(msg.Text)
	if text == "" {
		return
	}

	// Commands
	if strings.HasPrefix(text, "/") {
		cmd := strings.ToLower(strings.Fields(text)[0])
		if at := strings.IndexByte(cmd, '@'); at != -1 {
			cmd = cmd[:at]
		}
		switch cmd {
		case "/start":
			b.clearState(chatID)
			b.reply(ctx, chatID, "Welcome to Safar Trade! Send /login to verify your account and link this chat for notifications.")
		case "/login":
			b.setState(chatID, authState{step: stepAwaitEmail})
			b.reply(ctx, chatID, "Please enter your account email address (or /cancel to abort):")
		case "/cancel":
			b.clearState(chatID)
			b.reply(ctx, chatID, "Login canceled.")
		default:
			b.reply(ctx, chatID, "Unknown command. Use /login to link your account or /cancel to abort.")
		}
		return
	}

	// Interactive login flow
	st, ok := b.getState(chatID)
	if !ok {
		return
	}

	switch st.step {
	case stepAwaitEmail:
		if !strings.Contains(text, "@") {
			b.reply(ctx, chatID, "That does not look like a valid email. Please enter your email (or /cancel):")
			return
		}
		b.setState(chatID, authState{step: stepAwaitPassword, email: strings.ToLower(text)})
		b.reply(ctx, chatID, "Now enter your password (I will delete your message after checking):")
	case stepAwaitPassword:
		b.clearState(chatID)
		b.deleteMessage(ctx, chatID, msg.MessageID)

		if err := b.linkAccount(ctx, st.email, text, chatID); err != nil {
			b.reply(ctx, chatID, "Verification failed: "+err.Error()+"\nSend /login to try again.")
			return
		}
		b.reply(ctx, chatID, "Account verified! Your Telegram chat is now linked and ready to receive notifications.")
	}
}

func (b *authBot) linkAccount(ctx context.Context, email, password, chatID string) error {
	if b.apiURL == "" {
		return fmt.Errorf("SAFAR_API_URL is not configured")
	}

	body, err := json.Marshal(map[string]string{
		"email":            email,
		"password":         password,
		"telegram_chat_id": chatID,
	})
	if err != nil {
		return fmt.Errorf("failed to encode request")
	}

	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, b.apiURL+"/api/v1/auth/telegram/link", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("failed to build request")
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := b.gw.httpClient.Do(req)
	if err != nil {
		b.gw.logger.Warn("telegram link API unreachable", slog.String("error", err.Error()))
		return fmt.Errorf("server is unreachable right now")
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusOK {
		return nil
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return fmt.Errorf("invalid email or password")
	}
	if resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("account is disabled")
	}

	b.gw.logger.Warn("telegram link API returned error", slog.Int("status", resp.StatusCode))
	return fmt.Errorf("could not verify account right now")
}

func (b *authBot) reply(ctx context.Context, chatID, text string) {
	body, err := json.Marshal(map[string]string{
		"chat_id": chatID,
		"text":    text,
	})
	if err != nil {
		return
	}
	if _, _, err := b.gw.callTelegram(ctx, "sendMessage", "application/json", bytes.NewReader(body)); err != nil {
		b.gw.logger.Warn("bot reply failed", slog.String("chat_id", chatID), slog.String("error", err.Error()))
	}
}

func (b *authBot) deleteMessage(ctx context.Context, chatID string, messageID int64) {
	if messageID == 0 {
		return
	}
	body, err := json.Marshal(map[string]any{
		"chat_id":    chatID,
		"message_id": messageID,
	})
	if err != nil {
		return
	}
	// Best-effort so the password does not stay visible in chat history.
	_, _, _ = b.gw.callTelegram(ctx, "deleteMessage", "application/json", bytes.NewReader(body))
}

func (b *authBot) setState(chatID string, st authState) {
	b.mu.Lock()
	b.pending[chatID] = st
	b.mu.Unlock()
}

func (b *authBot) getState(chatID string) (authState, bool) {
	b.mu.Lock()
	st, ok := b.pending[chatID]
	b.mu.Unlock()
	return st, ok
}

func (b *authBot) clearState(chatID string) {
	b.mu.Lock()
	delete(b.pending, chatID)
	b.mu.Unlock()
}
