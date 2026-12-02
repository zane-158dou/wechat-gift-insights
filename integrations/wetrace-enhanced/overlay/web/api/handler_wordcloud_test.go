package api

import (
	"context"
	"fmt"
	"testing"
	"time"

	"github.com/afumu/wetrace/internal/model"
	"github.com/afumu/wetrace/store/types"
)

type fixtureWordCloudStore struct {
	sessions     []*model.Session
	sessionQuery types.SessionQuery
	messages     map[string][]*model.Message
	queries      []types.MessageQuery
}

func (s *fixtureWordCloudStore) GetSessions(_ context.Context, q types.SessionQuery) ([]*model.Session, error) {
	s.sessionQuery = q
	return s.sessions, nil
}

func (s *fixtureWordCloudStore) GetMessages(_ context.Context, q types.MessageQuery) ([]*model.Message, error) {
	s.queries = append(s.queries, q)
	return s.messages[q.Talker], nil
}

func TestScopedWordCloudUsesStoredIdentityAndActualRange(t *testing.T) {
	start := time.Date(2025, 3, 15, 0, 0, 0, 0, time.Local)
	end := start.AddDate(0, 0, 5).Add(-time.Nanosecond)
	day := start.AddDate(0, 0, 2)
	room := "friends@chatroom"
	store := &fixtureWordCloudStore{messages: map[string][]*model.Message{room: {
		{Seq: 1, Talker: room, Time: day, Type: 1, Content: "Go GO", IsSelf: true},
		{Seq: 2, Talker: room, Time: day, Type: 1, Content: "go!  ", Sender: "member-a", SenderName: "同名"},
		{Seq: 3, Talker: room, Time: end, Type: 1, Content: "go?", Sender: "member-b", SenderName: "同名"},
		{Seq: 4, Talker: room, Time: end.Add(time.Nanosecond), Type: 1, Content: "Go outside date", Sender: "member-a"},
		{Seq: 5, Talker: "other@chatroom", Time: day, Type: 1, Content: "Go outside room", Sender: "member-a"},
		{Seq: 6, Talker: room, Time: day, Type: 49, Content: "Go non-text", Sender: "member-a"},
	}}}
	ctx := context.Background()
	result, err := buildScopedWordCloud(ctx, store, room, "all", "", start, end, 30, "go", nil)
	if err != nil || result.TotalMessages != 3 || result.Focused.SelfCount != 2 || result.Focused.OtherCount != 2 ||
		result.ActualStart != "2025-03-17" || result.ActualEnd != "2025-03-19" || len(result.Senders) != 2 {
		t.Fatalf("incorrect scoped result: %#v, %v", result, err)
	}
	member, err := buildScopedWordCloud(ctx, store, room, "other", "member-a", start, end, 30, "go", nil)
	if err != nil || member.TotalMessages != 1 || member.Focused.Count != 1 || member.ActualEnd != "2025-03-17" ||
		len(member.Focused.Examples) != 1 || member.Focused.Examples[0].Text != "go!  " || member.Focused.Examples[0].ID != room+":2" {
		t.Fatalf("specific member evidence leaked or changed: %#v, %v", member, err)
	}
	self, err := buildScopedWordCloud(ctx, store, room, "self", "", start, end, 30, "go", nil)
	if err != nil || self.TotalMessages != 1 || self.Focused.Count != 2 || len(self.Focused.Examples) != 1 || self.Focused.Examples[0].Speaker != "我" {
		t.Fatalf("incorrect self result: %#v, %v", self, err)
	}
}

func TestGlobalWordCloudUsesBoundedScopedReads(t *testing.T) {
	store := &fixtureWordCloudStore{messages: make(map[string][]*model.Message)}
	start := time.Now().Add(-time.Hour)
	end := start.Add(time.Minute)
	for i := 0; i < wordCloudGlobalSessions+1; i++ {
		id := fmt.Sprintf("session-%d", i)
		store.sessions = append(store.sessions, &model.Session{UserName: id})
		for seq := 1; seq < wordCloudGlobalPerSession+2; seq++ {
			store.messages[id] = append(store.messages[id], &model.Message{
				Seq: int64(seq), Talker: id, Time: start, Type: 1, Content: "AI",
			})
		}
	}
	result, err := buildScopedWordCloud(context.Background(), store, "", "all", "", start, end, 30, "", nil)
	if err != nil || !result.Truncated || result.SessionsScanned != wordCloudGlobalSessions || result.TotalMessages != wordCloudGlobalSessions*wordCloudGlobalPerSession {
		t.Fatalf("global cap not reflected: %#v, %v", result, err)
	}
	if store.sessionQuery.Limit != wordCloudGlobalSessions+1 || len(store.queries) != wordCloudGlobalSessions {
		t.Fatalf("unexpected session selection and queries: %#v, %d", store.sessionQuery, len(store.queries))
	}
	for _, q := range store.queries {
		if q.Talker == "" || q.MsgType != 1 || q.Limit != wordCloudGlobalPerSession+1 || !q.StartTime.Equal(start) || !q.EndTime.Equal(end.Add(time.Second)) {
			t.Fatalf("unscoped message fetch: %#v", q)
		}
	}
}
