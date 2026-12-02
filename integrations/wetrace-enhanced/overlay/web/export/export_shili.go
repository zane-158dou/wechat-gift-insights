package export

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/afumu/wetrace/internal/model"
	"github.com/afumu/wetrace/store/types"
)

// Shili (拾礼) Memobase Chat JSON for one private chat.
//
// The field contract follows hosted/public/chat-import.mjs (normalizeGeneric):
// role user/assistant, content, alias, sender_id, created_at, source_row,
// type "non_text" for non-evidence rows, quotedContent and voice_transcript.
//
// Rules that never relax:
//   - Group chats are rejected, never downgraded to a two-person file.
//   - More than one sender for the same side, or more than 60,000 messages,
//     or a message over 256,000 UTF-16 units, or a file over 32 MiB: rejected.
//     Nothing is truncated silently.
//   - Native IDs (serverId, replyToServerId) are not invented: WeTrace does not
//     expose a reliable server message ID, so they are omitted.
//   - Placeholders such as [图片] are kept as type "non_text" and never become text.

const (
	shiliMaxMessages     = 60000
	shiliMaxMessageUnits = 256000
	shiliMaxFileBytes    = 32 * 1024 * 1024
	// One extra row is requested so that a truncated query is detected instead of exported.
	shiliQueryLimit = shiliMaxMessages + 1
)

// ErrShiliGroupChat is returned for group chats. The Shili profile import is two-person only.
var ErrShiliGroupChat = errors.New("当前支持双人聊天，请选择单聊导出")

type shiliRecord struct {
	Role            string `json:"role"`
	Content         string `json:"content"`
	Alias           string `json:"alias,omitempty"`
	SenderID        string `json:"sender_id,omitempty"`
	CreatedAt       string `json:"created_at,omitempty"`
	SourceRow       int    `json:"source_row"`
	Type            string `json:"type,omitempty"`
	QuotedContent   string `json:"quotedContent,omitempty"`
	VoiceTranscript bool   `json:"voice_transcript,omitempty"`
}

type shiliBlobData struct {
	Messages []shiliRecord `json:"messages"`
}

type shiliEnvelope struct {
	ExcludedCalls int           `json:"excluded_call_direction,omitempty"`
	BlobType      string        `json:"blob_type"`
	BlobData      shiliBlobData `json:"blob_data"`
}

// ShiliSummary reports what was exported and what was omitted, for the caller to show.
type ShiliSummary struct {
	Total          int            `json:"total"`
	Exported       int            `json:"exported"`
	Omitted        map[string]int `json:"omitted"`
	UserAlias      string         `json:"user_alias"`
	AssistantAlias string         `json:"assistant_alias"`
}

// ExportChatShili queries one chat and returns Shili Memobase Chat JSON.
func (s *Service) ExportChatShili(ctx context.Context, talker, talkerName string, startTime, endTime time.Time) ([]byte, error) {
	return s.ExportChatShiliAnalysis(ctx, talker, talkerName, startTime, endTime, false)
}

// The in-chat UI must explicitly opt in. Ordinary JSON exports remain strict.
func (s *Service) ExportChatShiliAnalysis(ctx context.Context, talker, talkerName string, startTime, endTime time.Time, omitCall bool) ([]byte, error) {
	query := types.MessageQuery{
		Talker:    talker,
		StartTime: startTime,
		EndTime:   endTime,
		Limit:     shiliQueryLimit,
		Offset:    0,
	}
	msgs, err := s.Store.GetMessages(ctx, query)
	if err != nil {
		return nil, err
	}
	data, _, err := buildShiliChat(talker, talkerName, msgs, time.Local, omitCall)
	return data, err
}

// BuildShiliChat maps already-loaded messages to Shili Memobase Chat JSON.
// It is pure, so the rules can be tested without a database.
func BuildShiliChat(talker, talkerName string, msgs []*model.Message, loc *time.Location) ([]byte, ShiliSummary, error) {
	return buildShiliChat(talker, talkerName, msgs, loc, false)
}

var ErrShiliCallDirection = errors.New("通话结果的方向与联系人账号冲突，默认不生成双人分析")

func buildShiliChat(talker, talkerName string, msgs []*model.Message, loc *time.Location, omitCall bool) ([]byte, ShiliSummary, error) {
	summary := ShiliSummary{Total: len(msgs), Omitted: map[string]int{}}
	if strings.HasSuffix(strings.ToLower(talker), "@chatroom") {
		return nil, summary, ErrShiliGroupChat
	}
	if len(msgs) > shiliMaxMessages {
		return nil, summary, fmt.Errorf("消息超过拾礼导入的 %d 条上限，请缩小时间范围后重新导出", shiliMaxMessages)
	}
	if loc == nil {
		loc = time.Local
	}

	roleSender := map[string]string{}
	roleAlias := map[string]string{}
	records := make([]shiliRecord, 0, len(msgs))

	var suspectCalls int
	witness := map[string]bool{}
	for index, m := range msgs {
		if m == nil {
			summary.Omitted["empty"]++
			continue
		}
		if m.IsChatRoom {
			return nil, summary, ErrShiliGroupChat
		}
		if m.Type == model.MessageTypeSystem {
			summary.Omitted["system"]++
			continue
		}

		role := "assistant"
		if m.IsSelf {
			role = "user"
		}
		sender := strings.TrimSpace(m.Sender)
		if m.Type == model.MessageTypeVOIP && m.Version == model.WeChatV4 && m.Talker == talker && sender == talker && m.IsSelf && talker != "" {
			suspectCalls++
			continue // never infer a direction; validate all other rows before offering retry
		}
		if omitCall && (sender == "" || (m.Talker != "" && m.Talker != talker) || (sender == talker) == m.IsSelf) {
			return nil, summary, fmt.Errorf("第 %d 条记录（类型 %d）的账号与会话方向不符；不能安全排除，请缩小时间范围", index+1, m.Type)
		}
		if m.Type == model.MessageTypeText && strings.TrimSpace(m.Content) != "" && sender != "" && m.Talker == talker && (sender == talker) != m.IsSelf {
			witness[role] = true
		}
		if sender != "" {
			if prev, ok := roleSender[role]; ok && prev != sender {
				return nil, summary, fmt.Errorf("第 %d 条（类型 %d）：同一方向出现多个发送者，可能包含第三方，请缩小范围或核对来源", index+1, m.Type)
			}
			roleSender[role] = sender
		}

		alias := strings.TrimSpace(m.SenderName)
		if alias == "" {
			alias = sender
		}
		if alias == "" && role == "assistant" {
			// The conversation's display name is the peer's name for a private chat.
			alias = strings.TrimSpace(talkerName)
		}
		if alias != "" {
			if _, ok := roleAlias[role]; !ok {
				roleAlias[role] = alias
			}
		}

		content, typ, quoted, voice := shiliContent(m)
		if typ == "" && strings.TrimSpace(content) == "" {
			summary.Omitted["empty"]++
			continue
		}
		if units := utf16Units(content); units > shiliMaxMessageUnits {
			return nil, summary, fmt.Errorf("单条消息超过拾礼导入的 %d 字符上限，已停止导出", shiliMaxMessageUnits)
		}

		rec := shiliRecord{
			Role:            role,
			Content:         content,
			Alias:           alias,
			SenderID:        sender,
			SourceRow:       len(records) + 1,
			Type:            typ,
			QuotedContent:   quoted,
			VoiceTranscript: voice,
		}
		if !m.Time.IsZero() {
			rec.CreatedAt = m.Time.In(loc).Format(time.RFC3339)
		}
		records = append(records, rec)
	}

	if suspectCalls > 0 {
		if !witness["user"] || !witness["assistant"] {
			return nil, summary, errors.New("通话方向冲突且缺少双方独立文本证据，无法分析")
		}
		if !omitCall {
			return nil, summary, ErrShiliCallDirection
		}
		summary.Omitted["call_direction"] = suspectCalls
	}
	summary.Exported = len(records)
	summary.UserAlias = roleAlias["user"]
	summary.AssistantAlias = roleAlias["assistant"]
	if len(records) == 0 {
		return nil, summary, errors.New("没有可导入到拾礼的文字消息")
	}

	var env shiliEnvelope
	env.ExcludedCalls = suspectCalls
	env.BlobType = "chat"
	env.BlobData.Messages = records
	data, err := json.Marshal(env)
	if err != nil {
		return nil, summary, fmt.Errorf("拾礼 JSON 编码失败: %w", err)
	}
	if len(data) > shiliMaxFileBytes {
		return nil, summary, fmt.Errorf("导出文件超过拾礼导入的 32 MiB 上限，请缩小时间范围后重新导出")
	}
	return data, summary, nil
}

// shiliContent returns the content, the non-text type (empty for textual rows),
// the quoted original text, and whether the content is a voice transcript.
func shiliContent(m *model.Message) (content string, typ string, quoted string, voice bool) {
	switch m.Type {
	case model.MessageTypeText:
		return m.Content, "", "", false
	case model.MessageTypeVoice:
		if vt, ok := m.Contents["voiceText"].(string); ok && strings.TrimSpace(vt) != "" {
			return vt, "", "", true
		}
		return "[语音]", "non_text", "", false
	case model.MessageTypeShare:
		if m.SubType != model.MessageSubTypeQuote {
			return "[分享]", "non_text", "", false
		}
		if refer, ok := m.Contents["refer"].(*model.Message); ok && refer != nil && refer.Type == model.MessageTypeText {
			quoted = refer.Content
		}
		if strings.TrimSpace(m.Content) == "" {
			return "[引用]", "non_text", quoted, false
		}
		return m.Content, "", quoted, false
	default:
		return "[" + shiliPlaceholderLabel(m.Type) + "]", "non_text", "", false
	}
}

func shiliPlaceholderLabel(t int64) string {
	switch t {
	case model.MessageTypeImage:
		return "图片"
	case model.MessageTypeVideo:
		return "视频"
	case model.MessageTypeAnimation:
		return "表情"
	case model.MessageTypeCard:
		return "名片"
	case model.MessageTypeLocation:
		return "位置"
	case model.MessageTypeVOIP:
		return "通话"
	default:
		return "其他"
	}
}

func utf16Units(s string) int {
	return len(utf16.Encode([]rune(s)))
}
