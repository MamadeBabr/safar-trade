package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func makePrivateMsg(chatID, msgID int64, text string) *tgMessage {
	m := &tgMessage{MessageID: msgID, Text: text}
	m.Chat.ID = chatID
	m.Chat.Type = "private"
	return m
}

func TestAuthBotLoginFlowSuccessAndCancel(t *testing.T) {
	var replies []string
	var deletedIDs []int64
	fakeTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/sendMessage"):
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if txt, ok := body["text"].(string); ok {
				replies = append(replies, txt)
			}
		case strings.HasSuffix(r.URL.Path, "/deleteMessage"):
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if id, ok := body["message_id"].(float64); ok {
				deletedIDs = append(deletedIDs, int64(id))
			}
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":1,"chat":{"id":77}}}`))
	}))
	defer fakeTG.Close()

	var linked map[string]string
	fakeAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/telegram/link" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&linked)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"user":{"id":1,"email":"trader@example.com","telegram_chat_id":"77"}}`))
	}))
	defer fakeAPI.Close()

	gw := newTestGateway(fakeTG.URL, "", "")
	bot := newAuthBot(gw, fakeAPI.URL)
	ctx := context.Background()

	// /login -> email -> password
	bot.handleMessage(ctx, makePrivateMsg(77, 1, "/login"))
	bot.handleMessage(ctx, makePrivateMsg(77, 2, "Trader@Example.com"))
	bot.handleMessage(ctx, makePrivateMsg(77, 3, "secret123"))

	if linked["email"] != "trader@example.com" || linked["password"] != "secret123" || linked["telegram_chat_id"] != "77" {
		t.Fatalf("unexpected link payload: %#v", linked)
	}
	if len(deletedIDs) != 1 || deletedIDs[0] != 3 {
		t.Fatalf("expected password message 3 to be deleted, got %v", deletedIDs)
	}
	if len(replies) < 3 || !strings.Contains(strings.ToLower(replies[len(replies)-1]), "verified") {
		t.Fatalf("expected verification confirmation reply, got %#v", replies)
	}

	// /cancel clears state
	bot.handleMessage(ctx, makePrivateMsg(77, 4, "/login"))
	bot.handleMessage(ctx, makePrivateMsg(77, 5, "/cancel"))
	if _, ok := bot.getState("77"); ok {
		t.Fatal("expected pending state to be cleared after /cancel")
	}
}

func TestAuthBotLoginInvalidCredentials(t *testing.T) {
	var lastReply string
	fakeTG := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/sendMessage") {
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			lastReply, _ = body["text"].(string)
		}
		_, _ = w.Write([]byte(`{"ok":true,"result":{"message_id":1,"chat":{"id":88}}}`))
	}))
	defer fakeTG.Close()

	fakeAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer fakeAPI.Close()

	gw := newTestGateway(fakeTG.URL, "", "")
	bot := newAuthBot(gw, fakeAPI.URL)
	ctx := context.Background()

	bot.handleMessage(ctx, makePrivateMsg(88, 1, "/login"))
	bot.handleMessage(ctx, makePrivateMsg(88, 2, "bad@example.com"))
	bot.handleMessage(ctx, makePrivateMsg(88, 3, "wrongpass"))

	if !strings.Contains(strings.ToLower(lastReply), "invalid email or password") {
		t.Fatalf("expected invalid credentials reply, got %q", lastReply)
	}
}
