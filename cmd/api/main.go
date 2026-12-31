// Package main wires the application: configuration, database connection,
// dependency injection, routing, middleware, and graceful shutdown.
//
// Node comparison:
// In an Express app, this corresponds to your `index.ts` / `server.ts` file,
// where you initialize Prisma/pg, configure `app.use(...)`, and call `app.listen()`.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humago"
	"github.com/go-playground/validator/v10"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/hossen/safar-trade/internal/chartclient"
	"github.com/hossen/safar-trade/internal/config"
	"github.com/hossen/safar-trade/internal/handler"
	"github.com/hossen/safar-trade/internal/ingestion/binance"
	"github.com/hossen/safar-trade/internal/ingestion/forexfactory"
	"github.com/hossen/safar-trade/internal/ingestion/trending"
	"github.com/hossen/safar-trade/internal/middleware"
	"github.com/hossen/safar-trade/internal/model"
	"github.com/hossen/safar-trade/internal/notify"
	tfCandle "github.com/hossen/safar-trade/internal/processing/candle"
	"github.com/hossen/safar-trade/internal/repository"
	"github.com/hossen/safar-trade/internal/scheduler"
	"github.com/hossen/safar-trade/internal/service"
	redisStore "github.com/hossen/safar-trade/internal/storage/redis"
	"github.com/hossen/safar-trade/internal/ws"
	"github.com/hossen/safar-trade/migrations"
)

func main() {
	// 1. Load typed configuration
	cfg, err := config.Load()
	if err != nil {
		fmt.Fprintf(os.Stderr, "failed to load config: %v\n", err)
		os.Exit(1)
	}

	// 2. Initialize structured logger (log/slog)
	// Node comparison: Like choosing between Pino JSON formatting in production vs pretty-print in dev.
	var logHandler slog.Handler
	logLevel := parseLogLevel(cfg.LogLevel)
	opts := &slog.HandlerOptions{Level: logLevel}

	if cfg.AppEnv == "production" {
		logHandler = slog.NewJSONHandler(os.Stdout, opts)
	} else {
		logHandler = slog.NewTextHandler(os.Stdout, opts)
	}
	logger := slog.New(logHandler)
	slog.SetDefault(logger)

	logger.Info("starting application",
		slog.String("env", cfg.AppEnv),
		slog.Int("port", cfg.Port),
	)

	// 3. Handle optional migration CLI flags (e.g. -migrate=status or -migrate=down)
	migrateFlag := flag.String("migrate", "up", "migration action: up, down, status")
	flag.Parse()

	if *migrateFlag == "down" {
		if err := migrations.Down(cfg.DatabaseURL); err != nil {
			logger.Error("migration rollback failed", slog.Any("error", err))
			os.Exit(1)
		}
		logger.Info("database rollback completed")
		return
	}
	if *migrateFlag == "status" {
		if err := migrations.Status(cfg.DatabaseURL); err != nil {
			logger.Error("migration status check failed", slog.Any("error", err))
			os.Exit(1)
		}
		return
	}

	// 4. Automatically run embedded database migrations on startup
	logger.Info("checking and applying database migrations...")
	if err := migrations.Up(cfg.DatabaseURL, logger); err != nil {
		logger.Error("failed to apply database migrations", slog.Any("error", err))
		os.Exit(1)
	}

	// 5. Setup root context that cancels on SIGINT (Ctrl+C) or SIGTERM (Docker/K8s stop signal)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop() // Cleans up signal listener when main exits

	// 4. Initialize PostgreSQL connection pool (pgxpool)
	poolConfig, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		logger.Error("failed to parse database connection URL", slog.Any("error", err))
		os.Exit(1)
	}
	// Tuned for 2GB RAM low-memory environment
	poolConfig.MaxConns = 10
	poolConfig.MinConns = 2
	poolConfig.MaxConnLifetime = 1 * time.Hour

	// Use an initial ping context with a 5-second deadline
	connectCtx, cancelConnect := context.WithTimeout(ctx, 5*time.Second)
	defer cancelConnect()

	dbPool, err := pgxpool.NewWithConfig(connectCtx, poolConfig)
	if err != nil {
		logger.Error("unable to connect to database pool", slog.Any("error", err))
		os.Exit(1)
	}
	defer dbPool.Close() // Drains connections cleanly on termination

	// Ping database to verify connection health
	if err := dbPool.Ping(connectCtx); err != nil {
		logger.Warn("database ping failed: database may be offline or starting up", slog.Any("error", err))
	} else {
		logger.Info("database connection established successfully")
	}

	// 5. Initialize Redis connection pool
	redisClient, err := redisStore.NewClient(ctx, cfg.RedisURL, logger)
	if err != nil {
		logger.Warn("redis connection initialized with warning: redis may be offline or starting up", slog.Any("error", err))
	} else {
		defer redisClient.Close()
	}
	candleStore := redisStore.NewCandleStore(redisClient, 0)

	// 5. Instantiate dependencies (Clean Architecture / Dependency Injection)
	validate := validator.New()

	// Note domain
	noteRepo := repository.NewNoteRepository(dbPool)
	noteService := service.NewNoteService(noteRepo)
	noteHandler := handler.NewNoteHandler(noteService, validate)

	// Forex Factory Ingestion domain
	economicEventRepo := repository.NewEconomicEventRepository(dbPool)
	ffClient, err := forexfactory.NewClient(logger)
	if err != nil {
		logger.Error("failed to initialize Forex Factory TLS client", slog.Any("error", err))
		os.Exit(1)
	}
	ffIngester := forexfactory.NewIngester(ffClient, economicEventRepo, logger, cfg.ForexFactoryJSONPath)
	ingestionHandler := handler.NewIngestionHandler(ffIngester, economicEventRepo, cfg.ForexFactoryJSONPath)

	// Binance CMC Trending Gainers-Losers Ingestion domain (Redis-backed)
	trendingStore := redisStore.NewTrendingStore(redisClient, 0)
	trendingClient, err := trending.NewClient(cfg.TrendingAPIURL, logger)
	if err != nil {
		logger.Error("failed to initialize Binance trending TLS client", slog.Any("error", err))
		os.Exit(1)
	}
	trendingIngester := trending.NewIngester(trendingClient, trendingStore, logger, cfg.TrendingJSONPath)
	trendingHandler := handler.NewTrendingHandler(trendingIngester, trendingStore, cfg.TrendingJSONPath)

	// Auth, Subscription & Protected Market Data domains
	tfRepo := tfCandle.NewRepository(dbPool, redisClient)
	subStore := redisStore.NewSubscriptionStore(redisClient)
	userRepo := repository.NewUserRepository(dbPool)
	packageRepo := repository.NewPackageRepository(dbPool)
	subRepo := repository.NewSubscriptionRepository(dbPool)
	sessionRepo := repository.NewSessionRepository(dbPool)

	subService := service.NewSubscriptionService(subRepo, packageRepo, subStore, cfg.SubscriptionCacheTTL)
	authService := service.NewAuthService(userRepo, sessionRepo, subService, cfg.JWTSecret, cfg.JWTAccessTTL, cfg.JWTRefreshTTL)

	authHandler := handler.NewAuthHandler(authService, subService, userRepo)
	subHandler := handler.NewSubscriptionHandler(subService)
	dataHandler := handler.NewDataHandler(tfRepo, economicEventRepo, trendingStore)
	chartStateRepo := repository.NewChartStateRepository(dbPool)
	chartStateHandler := handler.NewChartStateHandler(chartStateRepo)
	watchlistRepo := repository.NewWatchlistRepository(dbPool)
	watchlistHandler := handler.NewWatchlistHandler(watchlistRepo)
	priceAlertRepo := repository.NewPriceAlertRepository(dbPool)
	priceAlertService := service.NewPriceAlertService(priceAlertRepo, logger, cfg.AlertWebhookURL)
	chartClient := chartclient.NewClient(cfg.ChartAPIURL, logger)
	priceAlertService.SetCandleRepo(tfRepo)
	priceAlertService.SetChartClient(chartClient)
	tgClient := notify.NewTelegramClient(cfg.TelegramGatewayURL, cfg.TelegramGatewayToken, cfg.TelegramDefaultChatID, logger)
	if err := priceAlertService.LoadActive(ctx); err != nil {
		logger.Warn("failed to load active price alerts on startup", slog.Any("error", err))
	}
	priceAlertHandler := handler.NewPriceAlertHandler(priceAlertService)
	indicatorHandler := handler.NewIndicatorHandler(tfRepo)

	// Demo Trading domain (token-gated, up to 7 days, leveraged paper trading)
	demoRepo := repository.NewDemoRepository(dbPool)
	demoService := service.NewDemoService(demoRepo, logger)
	if err := demoService.LoadActive(ctx); err != nil {
		logger.Warn("failed to load active demo positions & orders on startup", slog.Any("error", err))
	}
	demoHandler := handler.NewDemoHandler(demoService)

	// WebSocket Real-time Hub & Streaming Handler
	wsHub := ws.NewHub(logger)
	go wsHub.Run(ctx)
	wsHandler := handler.NewWSHandler(wsHub, authService, subService, logger, cfg.CORSOrigin)
	aiHandler := handler.NewAIHandler(wsHub, cfg.GeminiAPIKey, cfg.GeminiModel)
	aiHandler.SetContextProviders(tfRepo, economicEventRepo, trendingStore, chartStateRepo)

	// Wire real-time alert, chart state persistence & subscription hooks
	ffIngester.SetAlertNotifier(wsHub.BroadcastAlert)
	priceAlertService.SetNotifier(func(ev service.AlertTriggerEvent) {
		alert := ev.Alert
		currentPrice := ev.TriggeredPrice
		summary := alert.Summary()

		title := fmt.Sprintf("[%s] Price Alert Triggered", alert.Symbol)
		msg := fmt.Sprintf("%s crossed %g (current: %g)", alert.Symbol, alert.TargetPrice, currentPrice)
		if alert.IsCompound() {
			tfLabel := ""
			if alert.Timeframe != nil && *alert.Timeframe != "" {
				tfLabel = " (" + *alert.Timeframe + ")"
			}
			title = fmt.Sprintf("[%s%s] Indicator Alert Triggered", alert.Symbol, tfLabel)
			msg = fmt.Sprintf("%s | price: %g", summary, currentPrice)
		}
		if len(ev.TriggeredValues) > 0 {
			keys := make([]string, 0, len(ev.TriggeredValues))
			for k := range ev.TriggeredValues {
				if k != "price" {
					keys = append(keys, k)
				}
			}
			sort.Strings(keys)
			if len(keys) > 0 {
				parts := make([]string, 0, len(keys))
				for _, k := range keys {
					parts = append(parts, fmt.Sprintf("%s=%.4g", k, ev.TriggeredValues[k]))
				}
				msg += "\n" + strings.Join(parts, ", ")
			}
		}
		if alert.Note != "" {
			msg += "\n" + alert.Note
		}

		meta := map[string]any{
			"alert_id":         alert.ID,
			"symbol":           alert.Symbol,
			"condition":        alert.Condition,
			"summary":          summary,
			"target_price":     alert.TargetPrice,
			"triggered_price":  currentPrice,
			"triggered_values": ev.TriggeredValues,
			"has_chart":        len(ev.ChartPNG) > 0,
		}
		if alert.Timeframe != nil && *alert.Timeframe != "" {
			meta["timeframe"] = *alert.Timeframe
		}
		payload := ws.AlertPayload{
			ID:        fmt.Sprintf("price-%d", alert.ID),
			Level:     "warning",
			Title:     title,
			Message:   msg,
			Category:  "price_alert",
			Timestamp: time.Now().UnixMilli(),
			Metadata:  meta,
		}
		wsHub.SendToUser(alert.UserID, ws.NewServerEvent("alert", "alerts", payload, ""))

		caption := title + "\n" + msg
		if tgClient.Enabled() {
			go func(userID int64, cap string, chartPNG []byte, symbol string, tf string) {
				lookupCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
				defer cancel()
				u, err := userRepo.GetByID(lookupCtx, userID)
				if err != nil || u.TelegramChatID == nil {
					return
				}
				chatID := strings.TrimSpace(*u.TelegramChatID)
				if chatID == "" {
					return
				}
				if len(chartPNG) > 0 {
					if len(cap) > 1024 {
						cap = cap[:1021] + "..."
					}
					filename := fmt.Sprintf("%s_%s.png", symbol, tf)
					tgClient.SendPNGAsync(chatID, cap, filename, chartPNG)
				} else {
					if len(cap) > 4096 {
						cap = cap[:4093] + "..."
					}
					tgClient.SendTextAsync(chatID, cap)
				}
			}(alert.UserID, caption, ev.ChartPNG, alert.Symbol, func() string {
				if alert.ChartConfig != nil && alert.ChartConfig.Timeframe != "" {
					return alert.ChartConfig.Timeframe
				}
				if alert.Timeframe != nil && *alert.Timeframe != "" {
					return *alert.Timeframe
				}
				return "15m"
			}())
		}
	})
	demoService.SetNotifier(func(userID int64, eventType, title, message string, meta map[string]any) {
		payload := ws.AlertPayload{
			ID:        fmt.Sprintf("demo-%d", time.Now().UnixNano()),
			Level:     "info",
			Title:     title,
			Message:   message,
			Category:  "demo_trading",
			Timestamp: time.Now().UnixMilli(),
			Metadata:  meta,
		}
		wsHub.SendToUser(userID, ws.NewServerEvent(eventType, "alerts", payload, message))
	})
	wsHub.SetChartStateHandlers(
		func(ctx context.Context, userID int64, symbol string) (any, error) {
			st, err := chartStateRepo.Get(ctx, userID, symbol)
			if err != nil {
				if errors.Is(err, repository.ErrNotFound) {
					return model.ChartStateResponse{
						Symbol:    symbol,
						Timeframe: "15m",
						Drawings:  json.RawMessage(`{"version":1,"drawings":[]}`),
						Layout:    json.RawMessage(`{}`),
					}, nil
				}
				return nil, err
			}
			drawings := st.Drawings
			if len(drawings) == 0 {
				drawings = json.RawMessage(`{"version":1,"drawings":[]}`)
			}
			layout := st.Layout
			if len(layout) == 0 {
				layout = json.RawMessage(`{}`)
			}
			return model.ChartStateResponse{
				Symbol:    st.Symbol,
				Timeframe: st.Timeframe,
				Drawings:  drawings,
				Layout:    layout,
				UpdatedAt: &st.UpdatedAt,
			}, nil
		},
		func(ctx context.Context, userID int64, symbol, timeframe string, drawings, layout json.RawMessage) (any, error) {
			if len(drawings) == 0 {
				drawings = json.RawMessage(`{"version":1,"drawings":[]}`)
			}
			if !json.Valid(drawings) {
				return nil, errors.New("invalid drawings JSON")
			}
			if len(layout) == 0 {
				layout = json.RawMessage(`{}`)
			}
			if !json.Valid(layout) {
				return nil, errors.New("invalid layout JSON")
			}
			saved, err := chartStateRepo.Upsert(ctx, &model.ChartState{
				UserID:    userID,
				Symbol:    symbol,
				Timeframe: timeframe,
				Drawings:  drawings,
				Layout:    layout,
			})
			if err != nil {
				return nil, err
			}
			return model.ChartStateResponse{
				Symbol:    saved.Symbol,
				Timeframe: saved.Timeframe,
				Drawings:  saved.Drawings,
				Layout:    saved.Layout,
				UpdatedAt: &saved.UpdatedAt,
			}, nil
		},
	)
	subHandler.SetOnCancel(func(userID int64) {
		wsHub.DisconnectUser(userID, "subscription canceled")
	})
	chartStateHandler.SetStateNotifier(func(userID int64, st model.ChartStateResponse) {
		wsHub.SendToUser(userID, ws.NewServerEvent("chart_state", "chart_state:"+st.Symbol, st, "chart state updated"))
	})

	// 6. Setup Router & Documentation (Standard Library Go 1.22+ ServeMux + Huma OpenAPI 3.1)
	mux := http.NewServeMux()
	authMW := middleware.RequireAuth(authService)
	adminMW := middleware.RequireAdmin()
	subMW := middleware.RequireSubscription(subService)
	noteHandler.RegisterRoutes(mux, authMW)
	ingestionHandler.RegisterRoutes(mux, authMW, adminMW, subMW)
	trendingHandler.RegisterRoutes(mux, authMW, adminMW, subMW)
	wsHandler.RegisterRoutes(mux)

	// Configure Huma v2 with automatic interactive OpenAPI documentation at /docs
	humaConfig := huma.DefaultConfig("Safar Trade API", "1.0.0")
	if humaConfig.OpenAPI.Components == nil {
		humaConfig.OpenAPI.Components = &huma.Components{}
	}
	humaConfig.OpenAPI.Components.SecuritySchemes = map[string]*huma.SecurityScheme{
		"bearerAuth": {
			Type:         "http",
			Scheme:       "bearer",
			BearerFormat: "JWT",
			Description:  "Enter JWT access token with Bearer prefix",
		},
	}
	api := humago.New(mux, humaConfig)

	// Define Huma security and subscription middlewares
	humaAuthMW := huma.Middlewares{middleware.NewHumaAuthMiddleware(api, authService)}
	humaSubMW := huma.Middlewares{
		middleware.NewHumaAuthMiddleware(api, authService),
		middleware.NewHumaRequireSubscriptionMiddleware(api, subService),
	}

	authHandler.RegisterRoutes(api, humaAuthMW)
	subHandler.RegisterRoutes(api, humaAuthMW)
	dataHandler.RegisterRoutes(api, humaSubMW)
	chartStateHandler.RegisterRoutes(api, humaAuthMW)
	watchlistHandler.RegisterRoutes(api, humaAuthMW)
	priceAlertHandler.RegisterRoutes(api, humaAuthMW)
	demoHandler.RegisterRoutes(api, humaAuthMW)
	indicatorHandler.RegisterRoutes(api, humaSubMW)
	aiHandler.RegisterRoutes(api, humaAuthMW)

	// Serve Static Frontend UI from ./public
	fileServer := http.FileServer(http.Dir("./public"))
	mux.Handle("GET /", fileServer)

	// 7. Apply Middleware Chain (includes 5 req/min in-memory rate limit for /api/v1/ai/* routes)
	rateLimiter := middleware.NewRateLimiter(5, time.Minute)
	wsHub.SetAIChatHandler(func(ctx context.Context, userID int64, message, symbol, timeframe string) (any, error) {
		key := fmt.Sprintf("ws-ai-user:%d", userID)
		allowed, _, retryAfter := rateLimiter.Allow(key)
		if !allowed {
			retrySec := int(retryAfter.Seconds())
			if retrySec < 1 {
				retrySec = 1
			}
			return nil, fmt.Errorf("rate limit exceeded: max 5 AI requests per minute (retry in %ds)", retrySec)
		}
		return aiHandler.Chat(ctx, userID, message, symbol, timeframe)
	})
	appHandler := middleware.Chain(
		mux,
		middleware.Recoverer(logger),
		middleware.RequestID,
		middleware.Logger(logger),
		middleware.CORS(cfg.CORSOrigin),
		rateLimiter.Middleware(),
	)

	// 8. Start Background Scheduler if enabled
	var sched *scheduler.Scheduler
	if cfg.EnableScheduler {
		var jobs []scheduler.Job
		jobs = append(jobs, scheduler.Job{
			Name:     "forex-factory",
			Interval: cfg.IngestionInterval,
			Run: func(ctx context.Context) (scheduler.JobResult, error) {
				res, err := ffIngester.Ingest(ctx)
				if err != nil {
					return scheduler.JobResult{}, err
				}
				return scheduler.JobResult{
					ItemsSaved: res.Upserted,
					DurationMs: res.DurationMs,
				}, nil
			},
		})
		if cfg.EnableTrendingIngestion {
			jobs = append(jobs, scheduler.Job{
				Name:     "binance-trending-gainers-losers",
				Interval: cfg.TrendingIngestionInterval,
				Run: func(ctx context.Context) (scheduler.JobResult, error) {
					res, err := trendingIngester.Ingest(ctx)
					if err != nil {
						return scheduler.JobResult{}, err
					}
					return scheduler.JobResult{
						ItemsSaved: res.Saved,
						DurationMs: res.DurationMs,
					}, nil
				},
			})
		}
		jobs = append(jobs, scheduler.Job{
			Name:     "demo-expiry",
			Interval: 1 * time.Minute,
			Run: func(ctx context.Context) (scheduler.JobResult, error) {
				start := time.Now()
				expired, err := demoService.ExpireDueAccounts(ctx)
				if err != nil {
					return scheduler.JobResult{}, err
				}
				return scheduler.JobResult{
					ItemsSaved: expired,
					DurationMs: time.Since(start).Milliseconds(),
				}, nil
			},
		})
		sched = scheduler.NewScheduler(logger, jobs...)
		sched.Start(ctx)
	}

	// 9. Start Binance Spot & Futures WebSocket Collector and Multi-Timeframe Processor if enabled
	var binanceCollector *binance.Collector
	var tfProcessor tfCandle.Processor

	if cfg.EnableBinance {
		var symbols []string
		if cfg.BinanceSymbols != "" {
			for _, s := range strings.Split(cfg.BinanceSymbols, ",") {
				if trimmed := strings.TrimSpace(s); trimmed != "" {
					symbols = append(symbols, trimmed)
				}
			}
		}

		binanceCollector = binance.NewCollector(
			binance.CollectorConfig{
				SpotWSURL:           cfg.BinanceSpotWSURL,
				FuturesWSURL:        cfg.BinanceFuturesWSURL,
				FuturesSymbolSuffix: "_FUTURES",
				FlushInterval:       cfg.BinanceFlushInterval,
				ExplicitSymbols:     symbols,
			},
			candleStore,
			logger,
		)
		dataHandler.SetSymbolsProvider(binanceCollector.ActiveSymbols)

		// Initialize multi-timeframe candle processor (5m, 15m, 30m, 60m, 240m, 1d, 1w, 1M)
		tfProcessor = tfCandle.NewProcessor(tfRepo, redisClient, logger, cfg.BinanceFlushInterval)
		tfProcessor.Start(ctx)

		// Register listener: each candle update updates in-memory timeframe bars & Redis, evaluates price alerts & demo positions, and broadcasts live tick
		binanceCollector.RegisterCandleListener(func(candle *model.Candle) {
			if closeVal, err := strconv.ParseFloat(candle.Close, 64); err == nil && closeVal > 0 {
				priceAlertService.CheckPrice(candle.Symbol, closeVal)
				lowVal, _ := strconv.ParseFloat(candle.Low, 64)
				highVal, _ := strconv.ParseFloat(candle.High, 64)
				demoService.EvaluatePrice(candle.Symbol, lowVal, highVal, closeVal)
			}
			tfProcessor.Process(candle)
			wsHub.BroadcastCandle(candle.Symbol, "1m", ws.CandlePayload{
				Symbol:    candle.Symbol,
				Timeframe: "1m",
				O:         candle.Open,
				H:         candle.High,
				L:         candle.Low,
				C:         candle.Close,
				V:         candle.Volume,
				T:         candle.OpenTime,
				IsClosed:  candle.IsClosed,
			})
		})

		// Listen to multi-timeframe bar updates (5m, 15m, 30m, 60m, etc.), evaluate compound alerts, and stream to WebSocket
		tfProcessor.RegisterListener(func(tf tfCandle.Timeframe, c *tfCandle.TimeframeCandle) {
			priceAlertService.CheckCandle(tf, c)
			wsHub.BroadcastCandle(c.Symbol, string(tf), c)
		})

		go func() {
			if err := binanceCollector.Start(ctx); err != nil {
				logger.Error("failed to start Binance collector", slog.Any("error", err))
			}
		}()
	}

	// 9. Configure HTTP Server
	server := &http.Server{
		Addr:         fmt.Sprintf(":%d", cfg.Port),
		Handler:      appHandler,
		ReadTimeout:  cfg.ServerTimeout,
		WriteTimeout: cfg.ServerTimeout,
		IdleTimeout:  60 * time.Second,
	}

	// 10. Start server in a background Goroutine
	serverErrors := make(chan error, 1)
	go func() {
		logger.Info("HTTP server listening", slog.String("addr", server.Addr))
		err := server.ListenAndServe()
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- err
		}
	}()

	// 11. Wait for either an error or shutdown signal
	select {
	case err := <-serverErrors:
		logger.Error("server listener error", slog.Any("error", err))
		os.Exit(1)
	case <-ctx.Done():
		logger.Info("shutdown signal received, initiating graceful shutdown")
	}

	// 12. Graceful Shutdown
	if binanceCollector != nil {
		binanceCollector.Stop() // Flush cached candles and disconnect streams
	}
	if tfProcessor != nil {
		tfProcessor.Stop() // Flush any remaining finalized timeframe candles to database
	}
	if sched != nil {
		sched.Wait() // Wait for active background ingestion job to finish
	}

	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), cfg.ShutdownPeriod)
	defer cancelShutdown()

	if err := server.Shutdown(shutdownCtx); err != nil {
		logger.Error("server forced shutdown due to error", slog.Any("error", err))
		_ = server.Close()
	}

	logger.Info("server exited gracefully")
}

func parseLogLevel(levelStr string) slog.Level {
	switch levelStr {
	case "debug":
		return slog.LevelDebug
	case "warn":
		return slog.LevelWarn
	case "error":
		return slog.LevelError
	default:
		return slog.LevelInfo
	}
}
