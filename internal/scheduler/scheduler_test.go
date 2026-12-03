package scheduler_test

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"

	"github.com/hossen/safar-trade/internal/scheduler"
)

func TestScheduler_RunsMultipleJobsPeriodically(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	var ffRuns atomic.Int32
	var trendingRuns atomic.Int32

	sched := scheduler.NewScheduler(logger,
		scheduler.Job{
			Name:     "forex-factory",
			Interval: 25 * time.Millisecond,
			Run: func(ctx context.Context) (scheduler.JobResult, error) {
				ffRuns.Add(1)
				return scheduler.JobResult{ItemsSaved: 5, DurationMs: 1}, nil
			},
		},
		scheduler.Job{
			Name:     "binance-trending",
			Interval: 15 * time.Millisecond,
			Run: func(ctx context.Context) (scheduler.JobResult, error) {
				trendingRuns.Add(1)
				return scheduler.JobResult{ItemsSaved: 50, DurationMs: 2}, nil
			},
		},
	)

	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Millisecond)
	defer cancel()

	sched.Start(ctx)
	sched.Wait()

	if ffRuns.Load() < 2 {
		t.Errorf("expected forex-factory job to run at least twice, got %d", ffRuns.Load())
	}
	if trendingRuns.Load() < 3 {
		t.Errorf("expected binance-trending job to run at least 3 times, got %d", trendingRuns.Load())
	}
}
