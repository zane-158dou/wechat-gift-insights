package api

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/afumu/wetrace/internal/model"
	"github.com/afumu/wetrace/pkg/util"
	"github.com/afumu/wetrace/pkg/wordcloud"
	"github.com/afumu/wetrace/store/types"
	"github.com/afumu/wetrace/web/transport"
	"github.com/gin-gonic/gin"
)

const (
	wordCloudSessionLimit     = 5000
	wordCloudGlobalSessions   = 40
	wordCloudGlobalPerSession = 125
	wordCloudIgnoreLimit      = 50
)

type wordCloudStore interface {
	GetSessions(context.Context, types.SessionQuery) ([]*model.Session, error)
	GetMessages(context.Context, types.MessageQuery) ([]*model.Message, error)
}

type wordCloudSpeaker struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type wordCloudResponse struct {
	*wordcloud.WordCloudResult
	Talker               string             `json:"talker,omitempty"`
	Speaker              string             `json:"speaker"`
	Sender               string             `json:"sender,omitempty"`
	RequestedStart       string             `json:"requested_start"`
	RequestedEnd         string             `json:"requested_end"`
	ActualStart          string             `json:"actual_start,omitempty"`
	ActualEnd            string             `json:"actual_end,omitempty"`
	SessionsScanned      int                `json:"sessions_scanned"`
	SessionsWithMessages int                `json:"sessions_with_messages"`
	PerSessionLimit      int                `json:"per_session_limit"`
	Truncated            bool               `json:"truncated"`
	Senders              []wordCloudSpeaker `json:"senders"`
}

// GetWordCloud uses the already registered /analysis/wordcloud/:id route.
func (a *API) GetWordCloud(c *gin.Context) {
	talker := c.Param("id")
	if strings.TrimSpace(talker) == "" || strings.Contains(talker, ",") {
		transport.BadRequest(c, "请选择一个有效的会话")
		return
	}
	a.getScopedWordCloud(c, talker)
}

// GetWordCloudGlobal uses the already registered /analysis/wordcloud/global route.
func (a *API) GetWordCloudGlobal(c *gin.Context) {
	a.getScopedWordCloud(c, "")
}

func (a *API) getScopedWordCloud(c *gin.Context, talker string) {
	c.Header("Cache-Control", "no-store")
	start, end := time.Unix(0, 0), time.Now()
	if raw := c.Query("time_range"); raw != "" {
		var ok bool
		start, end, ok = util.TimeRangeOf(raw)
		if !ok || start.After(end) {
			transport.BadRequest(c, "无效的日期范围")
			return
		}
	}
	limit := wordcloud.DefaultLimit
	if raw := c.Query("limit"); raw != "" {
		var err error
		limit, err = strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > wordcloud.MaxLimit {
			transport.BadRequest(c, "词汇数量须为 1–100")
			return
		}
	}
	speaker := c.DefaultQuery("speaker", "all")
	sender := c.Query("sender")
	if (speaker != "all" && speaker != "self" && speaker != "other") || (sender != "" && talker == "") {
		transport.BadRequest(c, "无效的发言人范围")
		return
	}
	focus := strings.ToLower(strings.TrimSpace(c.Query("term")))
	ignored := make(map[string]bool)
	if raw := c.Query("ignore"); raw != "" {
		if len(raw) > wordCloudIgnoreLimit*65 {
			transport.BadRequest(c, "忽略词列表过长")
			return
		}
		for _, term := range strings.Split(raw, ",") {
			if term != "" {
				ignored[strings.ToLower(term)] = true
			}
		}
	}
	if len(focus) > 64 || len(ignored) > wordCloudIgnoreLimit {
		transport.BadRequest(c, "词汇或忽略列表过长")
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 20*time.Second)
	defer cancel()
	response, err := buildScopedWordCloud(ctx, a.Store, talker, speaker, sender, start, end, limit, focus, ignored)
	if err != nil {
		transport.InternalServerError(c, "无法读取词云样本")
		return
	}
	transport.SendSuccess(c, response)
}

func buildScopedWordCloud(ctx context.Context, store wordCloudStore, talker, speaker, sender string, start, end time.Time, limit int, focus string, ignored map[string]bool) (*wordCloudResponse, error) {
	response := &wordCloudResponse{
		Talker: talker, Speaker: speaker, Sender: sender,
		RequestedStart: wordCloudDay(start), RequestedEnd: wordCloudDay(end),
		PerSessionLimit: wordCloudSessionLimit, Senders: []wordCloudSpeaker{},
	}
	talkers := []string{talker}
	if talker == "" {
		// Upstream SearchGlobalMessages does not apply the date predicate before
		// its limits and can omit compressed text. Use normal scoped reads instead.
		sessions, err := store.GetSessions(ctx, types.SessionQuery{Limit: wordCloudGlobalSessions + 1})
		if err != nil {
			return nil, err
		}
		response.PerSessionLimit = wordCloudGlobalPerSession
		if len(sessions) > wordCloudGlobalSessions {
			response.Truncated = true
			sessions = sessions[:wordCloudGlobalSessions]
		}
		talkers = nil
		seen := make(map[string]bool)
		for _, session := range sessions {
			if session != nil && session.UserName != "" && !strings.Contains(session.UserName, ",") && !seen[session.UserName] {
				talkers = append(talkers, session.UserName)
				seen[session.UserName] = true
			}
		}
	}
	var sources []wordcloud.Source
	var oldest, newest time.Time
	senders := make(map[string]string)
	for _, id := range talkers {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// V3 compares millisecond sequence numbers with an end expressed in
		// whole seconds. Read the boundary second and enforce exact dates below.
		messages, err := store.GetMessages(ctx, types.MessageQuery{
			Talker: id, StartTime: start, EndTime: end.Add(time.Second),
			MsgType: 1, Limit: response.PerSessionLimit + 1,
		})
		if err != nil {
			return nil, err
		}
		response.SessionsScanned++
		if len(messages) > response.PerSessionLimit {
			response.Truncated = true
			messages = messages[:response.PerSessionLimit]
		}
		before := len(sources)
		seen := make(map[int64]bool)
		for _, msg := range messages {
			if msg == nil || msg.Talker != id || msg.Type != 1 || msg.Time.Before(start) || msg.Time.After(end) ||
				len(msg.Content) > wordcloud.MaxTextBytes || strings.TrimSpace(msg.Content) == "" {
				continue
			}
			if msg.Seq != 0 {
				if seen[msg.Seq] {
					continue
				}
				seen[msg.Seq] = true
			}
			name := msg.SenderName
			if name == "" {
				name = msg.Sender
			}
			if talker != "" && !msg.IsSelf && msg.Sender != "" {
				senders[msg.Sender] = name
			}
			if (speaker == "self" && !msg.IsSelf) || (speaker == "other" && msg.IsSelf) || (sender != "" && msg.Sender != sender) {
				continue
			}
			if oldest.IsZero() || msg.Time.Before(oldest) {
				oldest = msg.Time
			}
			if newest.IsZero() || msg.Time.After(newest) {
				newest = msg.Time
			}
			if msg.IsSelf {
				name = "我"
			}
			var exampleID string
			if msg.Seq != 0 {
				exampleID = fmt.Sprintf("%s:%d", id, msg.Seq)
			}
			sources = append(sources, wordcloud.Source{IsSelf: msg.IsSelf, Example: wordcloud.Example{
				ID: exampleID, Speaker: name, Date: msg.Time.In(time.Local).Format(time.RFC3339), Text: msg.Content,
			}})
		}
		if len(sources) > before {
			response.SessionsWithMessages++
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !oldest.IsZero() {
		response.ActualStart, response.ActualEnd = wordCloudDay(oldest), wordCloudDay(newest)
	}
	for id, name := range senders {
		response.Senders = append(response.Senders, wordCloudSpeaker{ID: id, Name: name})
	}
	sort.Slice(response.Senders, func(i, j int) bool {
		a, b := response.Senders[i], response.Senders[j]
		if a.Name == b.Name {
			return a.ID < b.ID
		}
		return a.Name < b.Name
	})
	response.WordCloudResult = wordcloud.AnalyzeSources(sources, limit, focus, ignored)
	return response, nil
}

func wordCloudDay(t time.Time) string { return t.In(time.Local).Format(time.DateOnly) }
