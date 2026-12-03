package scheduler

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

// JobResult holds summary metrics returned by a scheduled ingestion run.
type JobResult struct {
	ItemsSaved int
	DurationMs int64
}

// Job defines a named periodic background ingestion task.
type Job struct {
	Name     string
	Interval time.Duration
	Run      func(ctx context.Context) (JobResult, error)
}

// Scheduler manages one or more periodic data ingestion jobs in the background.
type Scheduler struct {
	jobs   []Job
	logger *slog.Logger
	wg     sync.WaitGroup
}

// NewScheduler creates a Scheduler initialized with the provided periodic jobs.
func NewScheduler(logger *slog.Logger, jobs ...Job) *Scheduler {
	s := &Scheduler{
		logger: logger,
	}
	for _, job := range jobs {
		s.AddJob(job)
	}
	return s
}

// AddJob registers an additional periodic job before Start is called.
func (s *Scheduler) AddJob(job Job) {
	if job.Interval <= 0 {
		job.Interval = 1 * time.Hour
	}
	if job.Name == "" {
		job.Name = "ingestion"
	}
	s.jobs = append(s.jobs, job)
}

// Start spawns a background goroutine for each registered job, triggering it
// immediately on boot and then on every interval tick until ctx is cancelled.
func (s *Scheduler) Start(ctx context.Context) {
	for _, job := range s.jobs {
		j := job
		s.wg.Add(1)
		go s.runLoop(ctx, j)
	}
}

// Wait blocks until all scheduler background workers complete (called during graceful shutdown).
func (s *Scheduler) Wait() {
	s.wg.Wait()
}

func (s *Scheduler) runLoop(ctx context.Context, job Job) {
	defer s.wg.Done()

	s.logger.Info("starting ingestion background job",
		slog.String("job", job.Name),
		slog.Duration("interval", job.Interval),
	)

	// Execute an initial ingestion pass on startup
	s.executeJob(ctx, job)

	ticker := time.NewTicker(job.Interval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			s.logger.Info("ingestion background job stopped gracefully", slog.String("job", job.Name))
			return
		case <-ticker.C:
			s.executeJob(ctx, job)
		}
	}
}

func (s *Scheduler) executeJob(ctx context.Context, job Job) {
	if ctx.Err() != nil {
		return
	}

	s.logger.Info("triggering scheduled ingestion", slog.String("job", job.Name))

	// Create a dedicated job context with a 3-minute timeout
	jobCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()

	res, err := job.Run(jobCtx)
	if err != nil {
		s.logger.Error("scheduled ingestion failed",
			slog.String("job", job.Name),
			slog.Any("error", err),
		)
		return
	}

	s.logger.Info("scheduled ingestion finished successfully",
		slog.String("job", job.Name),
		slog.Int("items_saved", res.ItemsSaved),
		slog.Int64("duration_ms", res.DurationMs),
	)
}
