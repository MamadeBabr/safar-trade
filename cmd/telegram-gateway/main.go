package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
)

const (
	defaultPort        = "5010"
	defaultAPIBase     = "https://api.telegram.org"
	maxTextLen         = 4096
	maxCaptionLen      = 1024
	maxPhotoBytes      = 10 << 20 // 10 MB (Telegram sendPhoto limit)
	maxDocumentBytes   = 50 << 20 // 50 MB (Telegram sendDocument limit)
	maxJSONBodyBytes   = 70 << 20 // room for base64-encoded 50 MB PNG
	defaultHTTPTimeout = 15 * time.Second
)

var pngMagic = []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}

type gateway struct {
	botToken      string
	defaultChatID string
	authToken     string
	apiBase       string
	httpClient    *http.Client
	logger        *slog.Logger
}

type textRequest struct {
	ChatID    string `json:"chat_id"`
	Text      string `json:"text"`
	ParseMode string `json:"parse_mode,omitempty"`
}

type pngJSONRequest struct {
	ChatID      string `json:"chat_id"`
	ImageBase64 string `json:"image_base64"`
	Caption     string `json:"caption,omitempty"`
	ParseMode   string `json:"parse_mode,omitempty"`
	Filename    string `json:"filename,omitempty"`
	AsDocument  bool   `json:"as_document,omitempty"`
}

type apiResponse struct {
	OK        bool   `json:"ok"`
	MessageID int64  `json:"message_id,omitempty"`
	ChatID    string `json:"chat_id,omitempty"`
	Error     string `json:"error,omitempty"`
}

type telegramResponse struct {
	OK          bool   `json:"ok"`
	Description string `json:"description"`
	ErrorCode   int    `json:"error_code"`
	Result      struct {
		MessageID int64 `json:"message_id"`
		Chat      struct {
			ID int64 `json:"id"`
		} `json:"chat"`
	} `json:"result"`
}

func main() {
	_ = loadDotEnv(".env")

	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	botToken := strings.TrimSpace(os.Getenv("TG_BOT_TOKEN"))
	if botToken == "" {
		logger.Error("TG_BOT_TOKEN is required")
		os.Exit(1)
	}

	port := getEnv("TG_GATEWAY_PORT", defaultPort)
	gw := &gateway{
		botToken:      botToken,
		defaultChatID: strings.TrimSpace(os.Getenv("TG_DEFAULT_CHAT_ID")),
		authToken:     strings.TrimSpace(os.Getenv("TG_GATEWAY_TOKEN")),
		apiBase:       strings.TrimRight(getEnv("TG_API_BASE", defaultAPIBase), "/"),
		httpClient:    &http.Client{Timeout: defaultHTTPTimeout},
		logger:        logger,
	}

	server := &http.Server{
		Addr:         ":" + port,
		Handler:      gw.routes(),
		ReadTimeout:  20 * time.Second,
		WriteTimeout: 20 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	enablePolling, _ := strconv.ParseBool(getEnv("TG_ENABLE_POLLING", "true"))
	if enablePolling {
		safarAPIURL := getEnv("SAFAR_API_URL", "http://localhost:8080")
		bot := newAuthBot(gw, safarAPIURL)
		go bot.start(ctx)
	}

	go func() {
		logger.Info("telegram gateway listening", slog.String("addr", server.Addr))
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server error", slog.Any("error", err))
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	logger.Info("shutting down telegram gateway")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("shutdown error", slog.Any("error", err))
	}
}

func (g *gateway) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", g.handleHealth)
	mux.HandleFunc("POST /send/text", g.withAuth(g.handleSendText))
	mux.HandleFunc("POST /send/png", g.withAuth(g.handleSendPNG))
	return g.withRecover(mux)
}

func (g *gateway) withRecover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				g.logger.Error("panic recovered", slog.Any("panic", rec), slog.String("path", r.URL.Path))
				writeJSON(w, http.StatusInternalServerError, apiResponse{OK: false, Error: "internal server error"})
			}
		}()
		next.ServeHTTP(w, r)
	})
}

func (g *gateway) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if g.authToken == "" {
			next(w, r)
			return
		}
		header := r.Header.Get("Authorization")
		token, ok := strings.CutPrefix(header, "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(g.authToken)) != 1 {
			writeJSON(w, http.StatusUnauthorized, apiResponse{OK: false, Error: "unauthorized"})
			return
		}
		next(w, r)
	}
}

func (g *gateway) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, apiResponse{OK: true})
}

func (g *gateway) handleSendText(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)

	var req textRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "invalid JSON body"})
		return
	}

	chatID := g.resolveChatID(req.ChatID)
	if chatID == "" {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "chat_id is required"})
		return
	}
	if strings.TrimSpace(req.Text) == "" {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "text is required"})
		return
	}
	if len([]rune(req.Text)) > maxTextLen {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "text exceeds 4096 characters"})
		return
	}

	payload := map[string]any{
		"chat_id": chatID,
		"text":    req.Text,
	}
	if req.ParseMode != "" {
		payload["parse_mode"] = req.ParseMode
	}

	body, err := json.Marshal(payload)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, apiResponse{OK: false, Error: "failed to encode request"})
		return
	}

	status, tgResp, err := g.callTelegram(r.Context(), "sendMessage", "application/json", bytes.NewReader(body))
	if err != nil {
		g.logger.Warn("sendMessage failed", slog.String("chat_id", chatID), slog.String("error", err.Error()))
		writeJSON(w, status, apiResponse{OK: false, Error: err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, apiResponse{
		OK:        true,
		MessageID: tgResp.Result.MessageID,
		ChatID:    strconv.FormatInt(tgResp.Result.Chat.ID, 10),
	})
}

func (g *gateway) handleSendPNG(w http.ResponseWriter, r *http.Request) {
	ct := r.Header.Get("Content-Type")

	var (
		chatID     string
		caption    string
		parseMode  string
		filename   string
		asDocument bool
		pngBytes   []byte
		err        error
	)

	if strings.HasPrefix(strings.ToLower(ct), "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, maxDocumentBytes+(1<<20))
		if err = r.ParseMultipartForm(8 << 20); err != nil {
			writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "invalid multipart form or file too large"})
			return
		}
		chatID = r.FormValue("chat_id")
		caption = r.FormValue("caption")
		parseMode = r.FormValue("parse_mode")
		filename = r.FormValue("filename")
		asDocument, _ = strconv.ParseBool(r.FormValue("as_document"))

		file, header, ferr := r.FormFile("image")
		if ferr != nil {
			writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "image file field is required"})
			return
		}
		defer file.Close()

		if filename == "" && header != nil {
			filename = header.Filename
		}
		maxBytes := maxPhotoBytes
		if asDocument {
			maxBytes = maxDocumentBytes
		}
		pngBytes, err = io.ReadAll(io.LimitReader(file, int64(maxBytes)+1))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "failed to read image"})
			return
		}
		if len(pngBytes) > maxBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, apiResponse{OK: false, Error: "png exceeds size limit"})
			return
		}
	} else {
		r.Body = http.MaxBytesReader(w, r.Body, maxJSONBodyBytes)
		var req pngJSONRequest
		if err = json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "invalid JSON body"})
			return
		}
		chatID = req.ChatID
		caption = req.Caption
		parseMode = req.ParseMode
		filename = req.Filename
		asDocument = req.AsDocument

		encoded := req.ImageBase64
		if idx := strings.Index(encoded, ","); idx != -1 && strings.HasPrefix(encoded, "data:") {
			encoded = encoded[idx+1:]
		}
		pngBytes, err = base64.StdEncoding.DecodeString(strings.TrimSpace(encoded))
		if err != nil {
			writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "invalid image_base64"})
			return
		}
		maxBytes := maxPhotoBytes
		if asDocument {
			maxBytes = maxDocumentBytes
		}
		if len(pngBytes) > maxBytes {
			writeJSON(w, http.StatusRequestEntityTooLarge, apiResponse{OK: false, Error: "png exceeds size limit"})
			return
		}
	}

	chatID = g.resolveChatID(chatID)
	if chatID == "" {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "chat_id is required"})
		return
	}
	if len(caption) > 0 && len([]rune(caption)) > maxCaptionLen {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "caption exceeds 1024 characters"})
		return
	}
	if !isPNG(pngBytes) {
		writeJSON(w, http.StatusBadRequest, apiResponse{OK: false, Error: "file is not a valid PNG"})
		return
	}

	filename = sanitizeFilename(filename)
	method := "sendPhoto"
	field := "photo"
	if asDocument {
		method = "sendDocument"
		field = "document"
	}

	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("chat_id", chatID)
	if caption != "" {
		_ = mw.WriteField("caption", caption)
	}
	if parseMode != "" {
		_ = mw.WriteField("parse_mode", parseMode)
	}
	part, err := mw.CreateFormFile(field, filename)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, apiResponse{OK: false, Error: "failed to build upload"})
		return
	}
	if _, err := part.Write(pngBytes); err != nil {
		writeJSON(w, http.StatusInternalServerError, apiResponse{OK: false, Error: "failed to build upload"})
		return
	}
	if err := mw.Close(); err != nil {
		writeJSON(w, http.StatusInternalServerError, apiResponse{OK: false, Error: "failed to build upload"})
		return
	}

	status, tgResp, err := g.callTelegram(r.Context(), method, mw.FormDataContentType(), &buf)
	if err != nil {
		g.logger.Warn(method+" failed", slog.String("chat_id", chatID), slog.String("error", err.Error()))
		writeJSON(w, status, apiResponse{OK: false, Error: err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, apiResponse{
		OK:        true,
		MessageID: tgResp.Result.MessageID,
		ChatID:    strconv.FormatInt(tgResp.Result.Chat.ID, 10),
	})
}

func (g *gateway) callTelegram(ctx context.Context, method, contentType string, body io.Reader) (int, *telegramResponse, error) {
	url := fmt.Sprintf("%s/bot%s/%s", g.apiBase, g.botToken, method)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, body)
	if err != nil {
		return http.StatusInternalServerError, nil, errors.New("failed to build telegram request")
	}
	req.Header.Set("Content-Type", contentType)

	resp, err := g.httpClient.Do(req)
	if err != nil {
		return http.StatusBadGateway, nil, errors.New(g.redactToken(err.Error()))
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return http.StatusBadGateway, nil, errors.New("failed to read telegram response")
	}

	var tgResp telegramResponse
	if err := json.Unmarshal(raw, &tgResp); err != nil {
		return http.StatusBadGateway, nil, errors.New("invalid response from telegram")
	}

	if !tgResp.OK || resp.StatusCode >= 400 {
		msg := g.redactToken(tgResp.Description)
		if msg == "" {
			msg = fmt.Sprintf("telegram returned status %d", resp.StatusCode)
		}
		if resp.StatusCode == http.StatusTooManyRequests || tgResp.ErrorCode == http.StatusTooManyRequests {
			return http.StatusTooManyRequests, nil, errors.New(msg)
		}
		return http.StatusBadGateway, nil, errors.New(msg)
	}

	return http.StatusOK, &tgResp, nil
}

func (g *gateway) resolveChatID(chatID string) string {
	if trimmed := strings.TrimSpace(chatID); trimmed != "" {
		return trimmed
	}
	return g.defaultChatID
}

func (g *gateway) redactToken(s string) string {
	if g.botToken == "" {
		return s
	}
	return strings.ReplaceAll(s, g.botToken, "[REDACTED]")
}

func isPNG(data []byte) bool {
	return len(data) >= len(pngMagic) && bytes.Equal(data[:len(pngMagic)], pngMagic)
}

func sanitizeFilename(name string) string {
	name = filepath.Base(strings.TrimSpace(name))
	if name == "" || name == "." || name == "/" || name == `\` {
		return "image.png"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".png") {
		return name + ".png"
	}
	return name
}

func writeJSON(w http.ResponseWriter, status int, payload apiResponse) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func getEnv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func loadDotEnv(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()

	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.Trim(strings.TrimSpace(v), `"'`)
		if _, exists := os.LookupEnv(k); !exists {
			_ = os.Setenv(k, v)
		}
	}
	return scanner.Err()
}
