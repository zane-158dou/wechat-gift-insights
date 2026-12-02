package wordcloud

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestTokenize(t *testing.T) {
	text := "茶 我 的 哈哈 山茶花 The Go AI C C++ C# Node.js GPT-4 snake_case 123 🙂"
	want := []string{"茶", "山茶", "茶花", "go", "ai", "c", "c++", "c#", "node.js", "gpt-4", "snake_case"}
	if got := tokenize(text); !reflect.DeepEqual(got, want) {
		t.Fatalf("tokenize = %q, want %q", got, want)
	}
}

func TestRankDefaultLimitIgnoreAndUndo(t *testing.T) {
	parts := []string{"alpha alpha", "beta beta"}
	for i := 0; i < 40; i++ {
		parts = append(parts, fmt.Sprintf("word%02d", i))
	}
	sources := []Source{{Example: Example{Text: strings.Join(parts, " ")}, IsSelf: true}}
	base := AnalyzeSources(sources, 0, "", nil)
	filtered := AnalyzeSources(sources, 0, "", map[string]bool{"alpha": true})
	undo := AnalyzeSources(sources, 0, "", nil)
	if len(base.Words) != 30 || base.Words[0].Text != "alpha" || base.Words[0].SelfCount != 2 ||
		len(filtered.Words) != 30 || filtered.Words[0].Text != "beta" || filtered.TotalWords != base.TotalWords-2 || !reflect.DeepEqual(base, undo) {
		t.Fatalf("incorrect rank, ignore, or undo: %#v %#v", base, filtered)
	}
}

func TestFocusReturnsBoundedExactOriginalsOnly(t *testing.T) {
	sources := []Source{{Example: Example{Text: "newcomer", ID: "not-com"}}}
	for i := 0; i < 8; i++ {
		sources = append(sources, Source{Example: Example{Text: "  Go, GO!\n", ID: fmt.Sprint(i), Speaker: "sender", Date: "2025-03-17"}, IsSelf: i < 2})
	}
	ranked, err := json.Marshal(AnalyzeSources(sources, 30, "", nil))
	if err != nil || strings.Contains(string(ranked), "examples") || strings.Contains(string(ranked), "sender") {
		t.Fatalf("ordinary ranking contains originals: %s, %v", ranked, err)
	}
	focused := AnalyzeSources(sources, 30, "go", nil).Focused
	if focused.Count != 16 || focused.SelfCount != 4 || focused.OtherCount != 12 || len(focused.Examples) != MaxExamples {
		t.Fatalf("unexpected focused result: %#v", focused)
	}
	if got := focused.Examples[0]; got != sources[1].Example {
		t.Fatalf("example changed: %#v", got)
	}
	missing := AnalyzeSources(sources, 30, "com", nil).Focused
	if missing.Count != 0 || len(missing.Examples) != 0 {
		t.Fatalf("substring yielded evidence: %#v", missing)
	}
}
