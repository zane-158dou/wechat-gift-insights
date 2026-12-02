package api

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/afumu/wetrace/internal/model"
	"github.com/afumu/wetrace/store"
	"github.com/afumu/wetrace/store/types"
)

func TestSentimentDateRange(t *testing.T) {
	zone := time.FixedZone("local", 8*60*60)
	now := time.Date(2025, 3, 5, 15, 0, 0, 0, zone)
	start, end, ok := sentimentDateRange("2025-01-15~2025-01-15", now)
	if !ok || start.Format(time.RFC3339) != "2025-01-15T00:00:00+08:00" || end.Format(time.RFC3339) != "2025-01-15T23:59:59+08:00" {
		t.Fatalf("same day should include the full local day: %v to %v (ok=%t)", start, end, ok)
	}
	for _, value := range []string{"2025-01-15", "2025-01-15~", "2025-01-15~2025-01-14", "2025-02-30~2025-03-01"} {
		if _, _, ok := sentimentDateRange(value, now); ok {
			t.Errorf("accepted invalid range %q", value)
		}
	}
	start, end, ok = sentimentDateRange("", now)
	if !ok || start.Format(time.DateOnly) != "2005-03-05" || end != now {
		t.Fatalf("unexpected default range: %v to %v", start, end)
	}
}

func TestSentimentSampleCountsAndEvidence(t *testing.T) {
	evidence := sentimentEvidence{ID: "m1", Speaker: "甲", Date: "2025-01-22T03:05:00+08:00", Text: "谢谢！\n有帮助"}
	samples := []sentimentSample{
		{Period: "2025-05", sentimentEvidence: sentimentEvidence{ID: "m4"}},
		{Period: "2025-03", sentimentEvidence: sentimentEvidence{ID: "m3"}},
		{Period: "2025-01", sentimentEvidence: sentimentEvidence{ID: "m2"}},
		{Period: "2025-01", sentimentEvidence: evidence},
	}
	var model sentimentModelResult
	err := json.Unmarshal([]byte(`{
		"labels":{"positive":["m1","m1","unknown","m2"],"neutral":["m2","m3"]},
		"observations":[{"text":"有感谢的表达","evidence_ids":["unknown","m1","m1"],"evidence":[{"text":"invented"}]},{"text":"缺少可核实的引用","evidence_ids":["unknown"]}],
		"overall_score":1.5,"timeline":[{"period":"2025-02","score":0}]
	}`), &model)
	if err != nil {
		t.Fatal(err)
	}
	var result AISentimentResponse
	populateSentimentResult(&result, samples, model)
	if want := (sentimentCounts{SampleCount: 4, Positive: 1, Neutral: 1, Unclassified: 2}); result.Distribution != want {
		t.Errorf("distribution = %+v, want %+v", result.Distribution, want)
	}
	wantTimeline := []sentimentMonth{
		{Period: "2025-01", sentimentCounts: sentimentCounts{SampleCount: 2, Positive: 1, Unclassified: 1}},
		{Period: "2025-03", sentimentCounts: sentimentCounts{SampleCount: 1, Neutral: 1}},
		{Period: "2025-05", sentimentCounts: sentimentCounts{SampleCount: 1, Unclassified: 1}},
	}
	if !reflect.DeepEqual(result.Timeline, wantTimeline) {
		t.Errorf("timeline = %+v, want %+v", result.Timeline, wantTimeline)
	}
	if result.OverallScore != nil {
		t.Error("invalid score should not be displayed")
	}
	if len(result.Observations) != 2 || !reflect.DeepEqual(result.Observations[0].Evidence, []sentimentEvidence{evidence}) || len(result.Observations[1].Evidence) != 0 {
		t.Fatalf("evidence should only resolve unique source IDs: %+v", result.Observations)
	}
	serialized, err := json.Marshal(result)
	if err != nil || !strings.Contains(string(serialized), `"period":"2025-01","sample_count":2`) || !strings.Contains(string(serialized), `"evidence":[]`) {
		t.Fatalf("expected flat month counts and explicit missing evidence, got %s (err=%v)", serialized, err)
	}
}

func TestSentimentEmptyResult(t *testing.T) {
	var result AISentimentResponse
	populateSentimentResult(&result, nil, sentimentModelResult{})
	if result.Distribution.SampleCount != 0 || result.Timeline == nil || result.Observations == nil || result.OverallScore != nil {
		t.Fatalf("expected typed empty result, got %+v", result)
	}
}

type sentimentTestStore struct {
	store.Store
	queries []types.MessageQuery
}

func (s *sentimentTestStore) GetMessages(_ context.Context, query types.MessageQuery) ([]*model.Message, error) {
	s.queries = append(s.queries, query)
	if query.StartTime.Month() == time.February {
		return nil, nil
	}
	return []*model.Message{
		{Type: 1, Time: query.StartTime.Add(-time.Second), Content: "outside the window"},
		{Type: 34, Time: query.StartTime, Content: "not a text message"},
		{Type: 1, Time: query.StartTime, Content: " "},
		{Type: 1, Time: query.StartTime, Content: "exact sampled source"},
		{Type: 1, Time: query.EndTime.Add(time.Second), Content: "outside the window"},
	}, nil
}

func TestSentimentSamplingClipsPartialMonths(t *testing.T) {
	now := time.Date(2025, 3, 15, 0, 0, 0, 0, time.UTC)
	start, end, _ := sentimentDateRange("2025-01-15~2025-03-10", now)
	source := &sentimentTestStore{}
	api := &API{Store: source}
	samples, err := api.sampleSentimentMessages(context.Background(), start, end, "a-contact")
	if err != nil || len(samples) != 2 || samples[0].Period != "2025-01" || samples[1].Period != "2025-03" {
		t.Fatalf("expected two chronological nonempty months, got %+v (err=%v)", samples, err)
	}
	if len(source.queries) != 3 || !source.queries[0].EndTime.Equal(end) || !source.queries[2].StartTime.Equal(start) {
		t.Fatalf("query windows must be clipped to the selected dates: %+v", source.queries)
	}
	for i, query := range source.queries {
		if query.Talker != "a-contact" || query.MsgType != 1 || query.Limit != sentimentMonthlyLimit {
			t.Errorf("query %d does not use the selected talker and text-sample limit: %+v", i, query)
		}
	}
	for _, sample := range samples {
		if sample.Text != "exact sampled source" {
			t.Errorf("unexpected sample text: %+v", sample)
		}
	}
}
