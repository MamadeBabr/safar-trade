package forexfactory_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/hossen/safar-trade/internal/ingestion/forexfactory"
	"github.com/hossen/safar-trade/internal/model"
)

type mockClient struct {
	fetchDaysFn func(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error)
}

func (m *mockClient) FetchDays(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
	if m.fetchDaysFn != nil {
		return m.fetchDaysFn(ctx, beginDate, endDate)
	}
	return nil, errors.New("fetchDaysFn not implemented")
}

type mockEconomicEventRepo struct {
	upsertBatchFn func(ctx context.Context, events []model.EconomicEvent) (int, error)
	upsertFn      func(ctx context.Context, event *model.EconomicEvent) (*model.EconomicEvent, error)
	getByIDFn     func(ctx context.Context, id int64) (*model.EconomicEvent, error)
	listFn        func(ctx context.Context, limit, offset int32) ([]model.EconomicEvent, error)
}

func (m *mockEconomicEventRepo) Upsert(ctx context.Context, event *model.EconomicEvent) (*model.EconomicEvent, error) {
	if m.upsertFn != nil {
		return m.upsertFn(ctx, event)
	}
	return nil, errors.New("upsertFn not implemented")
}

func (m *mockEconomicEventRepo) UpsertBatch(ctx context.Context, events []model.EconomicEvent) (int, error) {
	if m.upsertBatchFn != nil {
		return m.upsertBatchFn(ctx, events)
	}
	return len(events), nil
}

func (m *mockEconomicEventRepo) GetByID(ctx context.Context, id int64) (*model.EconomicEvent, error) {
	if m.getByIDFn != nil {
		return m.getByIDFn(ctx, id)
	}
	return nil, errors.New("getByIDFn not implemented")
}

func (m *mockEconomicEventRepo) List(ctx context.Context, limit, offset int32) ([]model.EconomicEvent, error) {
	if m.listFn != nil {
		return m.listFn(ctx, limit, offset)
	}
	return nil, errors.New("listFn not implemented")
}

func TestIngester_Ingest(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	tmpFile := "test_forexfactory.json"
	defer os.Remove(tmpFile)

	sampleDays := []model.RawDay{
		{
			Date: "2026-10-25",
			Events: []model.RawEvent{
				{
					ID:         json.Number("101"),
					Name:       "Fed Chair Powell Speaks",
					Country:    "USD",
					Dateline:   json.Number("1729830000"),
					Currency:   "USD",
					ImpactName: "High",
					Actual:     "5.25%",
					Previous:   "5.50%",
					Forecast:   "5.25%",
					Revision:   "",
					Date:       "2026-10-25",
					URL:        "/calendar/101",
					TimeLabel:  "12:30pm",
				},
			},
		},
	}

	t.Run("successfully fetches, transforms, and stores economic events", func(t *testing.T) {
		clientMock := &mockClient{
			fetchDaysFn: func(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
				return sampleDays, nil
			},
		}

		var savedEvents []model.EconomicEvent
		repoMock := &mockEconomicEventRepo{
			upsertBatchFn: func(ctx context.Context, events []model.EconomicEvent) (int, error) {
				savedEvents = events
				return len(events), nil
			},
		}

		ingester := forexfactory.NewIngester(clientMock, repoMock, logger, tmpFile)
		res, err := ingester.Ingest(context.Background())

		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}

		if res.TotalEvents != 1 || res.Upserted != 1 {
			t.Errorf("expected 1 event upserted, got %d", res.Upserted)
		}

		if len(savedEvents) != 1 {
			t.Fatalf("expected 1 saved event, got %d", len(savedEvents))
		}

		event := savedEvents[0]
		if event.ID != 101 {
			t.Errorf("expected ID 101, got %d", event.ID)
		}
		if event.Dateline != 1729830000000 {
			t.Errorf("expected dateline in milliseconds 1729830000000, got %d", event.Dateline)
		}
		if event.Currency != "USD" || event.ImpactName != "High" {
			t.Errorf("unexpected event data: %+v", event)
		}

		// Verify local JSON copy was written
		if _, err := os.Stat(tmpFile); os.IsNotExist(err) {
			t.Errorf("expected JSON file %s to be created", tmpFile)
		}
	})

	t.Run("gracefully falls back to JSON when database is offline", func(t *testing.T) {
		defer os.Remove(tmpFile)

		clientMock := &mockClient{
			fetchDaysFn: func(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
				return sampleDays, nil
			},
		}
		repoMock := &mockEconomicEventRepo{
			upsertBatchFn: func(ctx context.Context, events []model.EconomicEvent) (int, error) {
				return 0, errors.New("dial tcp connection refused")
			},
		}

		ingester := forexfactory.NewIngester(clientMock, repoMock, logger, tmpFile)
		res, err := ingester.Ingest(context.Background())

		if err != nil {
			t.Fatalf("expected ingestion to succeed gracefully with JSON fallback, got: %v", err)
		}

		if res.Upserted != 0 {
			t.Errorf("expected 0 upserted to DB, got %d", res.Upserted)
		}
		if res.TotalEvents != 1 {
			t.Errorf("expected 1 total event, got %d", res.TotalEvents)
		}

		// Verify JSON file exists despite DB failure
		if _, err := os.Stat(tmpFile); os.IsNotExist(err) {
			t.Fatalf("expected fallback JSON file %s to exist", tmpFile)
		}
	})

	t.Run("handles client fetch errors gracefully", func(t *testing.T) {
		clientMock := &mockClient{
			fetchDaysFn: func(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
				return nil, errors.New("network timeout")
			},
		}
		repoMock := &mockEconomicEventRepo{}

		ingester := forexfactory.NewIngester(clientMock, repoMock, logger, "")
		_, err := ingester.Ingest(context.Background())

		if err == nil {
			t.Fatal("expected error, got nil")
		}
	})

	t.Run("emits deduplicated alerts for high-impact events with actuals", func(t *testing.T) {
		var actualValue = "5.25%"
		clientMock := &mockClient{
			fetchDaysFn: func(ctx context.Context, beginDate, endDate string) ([]model.RawDay, error) {
				return []model.RawDay{
					{
						Date: "2026-10-25",
						Events: []model.RawEvent{
							{
								ID:         json.Number("201"),
								Name:       "US CPI y/y",
								Country:    "USD",
								Currency:   "USD",
								ImpactName: "High",
								Actual:     actualValue,
								Forecast:   "5.10%",
								Previous:   "5.00%",
								Date:       "2026-10-25",
								TimeLabel:  "16:00",
								Dateline:   json.Number("1729830000"),
							},
							{
								ID:         json.Number("202"),
								Name:       "Upcoming High Impact Event",
								Country:    "EUR",
								Currency:   "EUR",
								ImpactName: "High",
								Actual:     "",
								Forecast:   "2.0%",
								Date:       "2026-10-26",
							},
							{
								ID:         json.Number("203"),
								Name:       "Minor Speech",
								Country:    "GBP",
								Currency:   "GBP",
								ImpactName: "Low",
								Actual:     "1.0%",
								Date:       "2026-10-25",
							},
						},
					},
				}, nil
			},
		}
		repoMock := &mockEconomicEventRepo{}

		type emittedAlert struct {
			level    string
			title    string
			message  string
			metadata map[string]any
		}
		var alerts []emittedAlert

		tmpAlertJSON := filepath.Join(t.TempDir(), "alerts_forexfactory.json")
		ing := forexfactory.NewIngester(clientMock, repoMock, logger, tmpAlertJSON)
		ing.SetAlertNotifier(func(level, title, message string, metadata map[string]any) {
			alerts = append(alerts, emittedAlert{
				level:    level,
				title:    title,
				message:  message,
				metadata: metadata,
			})
		})

		// 1st ingestion: emits 1 alert for event 201 (ignores 202 empty actual & 203 low impact)
		if _, err := ing.Ingest(context.Background()); err != nil {
			t.Fatalf("unexpected error on 1st ingest: %v", err)
		}
		if len(alerts) != 1 {
			t.Fatalf("expected 1 alert on 1st ingest, got %d", len(alerts))
		}
		if alerts[0].level != "warning" {
			t.Errorf("expected level warning, got %q", alerts[0].level)
		}
		if alerts[0].title != "[USD] US CPI y/y" {
			t.Errorf("unexpected alert title: %q", alerts[0].title)
		}
		if alerts[0].metadata["event_id"] != int64(201) {
			t.Errorf("expected event_id 201 in metadata, got %v", alerts[0].metadata["event_id"])
		}

		// 2nd ingestion with identical data: deduplicated (still 1 alert total)
		if _, err := ing.Ingest(context.Background()); err != nil {
			t.Fatalf("unexpected error on 2nd ingest: %v", err)
		}
		if len(alerts) != 1 {
			t.Fatalf("expected duplicate ingest not to spam alerts, got %d alerts", len(alerts))
		}

		// 3rd ingestion with updated Actual: emits new alert
		actualValue = "5.40%"
		if _, err := ing.Ingest(context.Background()); err != nil {
			t.Fatalf("unexpected error on 3rd ingest: %v", err)
		}
		if len(alerts) != 2 {
			t.Fatalf("expected 2 alerts after actual update, got %d", len(alerts))
		}
		if alerts[1].metadata["actual"] != "5.40%" {
			t.Errorf("expected updated actual 5.40%% in metadata, got %v", alerts[1].metadata["actual"])
		}
	})
}
