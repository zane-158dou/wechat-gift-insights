package wordcloud

import (
	"regexp"
	"sort"
	"strings"
	"unicode"
)

const (
	DefaultLimit = 30
	MaxLimit     = 100
	MaxExamples  = 5
	MaxTextBytes = 8192
)

type WordCloudResult struct {
	TotalMessages int          `json:"total_messages"`
	TotalWords    int          `json:"total_words"`
	Words         []*WordItem  `json:"words"`
	Focused       *FocusedWord `json:"focused,omitempty"`
}

type WordItem struct {
	Text       string `json:"text"`
	Count      int    `json:"count"`
	SelfCount  int    `json:"self_count"`
	OtherCount int    `json:"other_count"`
}

type Example struct {
	ID      string `json:"id,omitempty"`
	Speaker string `json:"speaker,omitempty"`
	Date    string `json:"date,omitempty"`
	Text    string `json:"text"`
}

type Source struct {
	Example
	IsSelf bool
}

type FocusedWord struct {
	WordItem
	Examples []Example `json:"examples"`
}

// The stop lists remove common filler, not words that suggest any preference.
var stopWords = makeSet(`的 了 是 在 我 你 他 她 它 们 这 那 有 和 就 不 也 都 要 会 可以 没有 什么 一个 我们 自己 他们 没 很 到 说 对 吗 啊 呢 吧 嗯 哦 哈 呀 嘛 哎 唉 喔 噢 把 被 让 给 从 去 来 上 下 里 中 大 小 多 少 个 人 还 能 做 看 想 知道 时候 现在 因为 所以 但是 如果 这个 那个 已经 可能 应该 怎么 为什么 这样 那样 一下 一些 然后 或者 而且 虽然 不过 只是 其实 觉得 比较 一样 哈哈 嗯嗯 好的 the a an and or is are am was were be been of to in on for it its i me my you your he she we they our this that with as at but so do did not`)
var codePattern = regexp.MustCompile(`[\pL\pN]+(?:[._-][\pL\pN]+)*(?:\+\+|#)?`)

func makeSet(words string) map[string]bool {
	set := make(map[string]bool)
	for _, word := range strings.Fields(words) {
		set[word] = true
	}
	return set
}

// Analyze preserves the upstream string-only API for other callers.
func Analyze(texts []string, limit int) *WordCloudResult {
	sources := make([]Source, 0, len(texts))
	for _, text := range texts {
		sources = append(sources, Source{Example: Example{Text: text}})
	}
	return AnalyzeSources(sources, limit, "", nil)
}

// AnalyzeSources ranks occurrences; a focused term has at most one unchanged
// stored example per source. Ordinary ranking never returns private message text.
func AnalyzeSources(sources []Source, limit int, focus string, ignored map[string]bool) *WordCloudResult {
	if limit <= 0 {
		limit = DefaultLimit
	}
	if limit > MaxLimit {
		limit = MaxLimit
	}
	result := &WordCloudResult{TotalMessages: len(sources), Words: []*WordItem{}}
	if focus != "" {
		result.Focused = &FocusedWord{WordItem: WordItem{Text: focus}, Examples: []Example{}}
	}
	freq := make(map[string]*WordItem)
	for _, source := range sources {
		if len(source.Text) > MaxTextBytes {
			continue
		}
		matched := false
		for _, term := range tokenize(source.Text) {
			if ignored[term] || (focus != "" && focus != term) {
				continue
			}
			item := freq[term]
			if item == nil {
				item = &WordItem{Text: term}
				freq[term] = item
			}
			result.TotalWords++
			item.Count++
			if source.IsSelf {
				item.SelfCount++
			} else {
				item.OtherCount++
			}
			matched = matched || term == focus
		}
		if matched && len(result.Focused.Examples) < MaxExamples {
			result.Focused.Examples = append(result.Focused.Examples, source.Example)
		}
	}
	if result.Focused != nil {
		if item := freq[focus]; item != nil {
			result.Focused.WordItem = *item
		}
		return result
	}
	for _, item := range freq {
		result.Words = append(result.Words, item)
	}
	sort.Slice(result.Words, func(i, j int) bool {
		if result.Words[i].Count == result.Words[j].Count {
			return result.Words[i].Text < result.Words[j].Text
		}
		return result.Words[i].Count > result.Words[j].Count
	})
	if len(result.Words) > limit {
		result.Words = result.Words[:limit]
	}
	return result
}

// Keep useful single Han characters and short technical tokens, but reject
// pure numbers and long identifiers. Han text uses overlapping pairs, not a
// dictionary; do not treat these pairs as interpreted topics.
func tokenize(text string) []string {
	words := []string{}
	appendWord := func(word string) {
		if !stopWords[word] {
			words = append(words, word)
		}
	}
	runes := []rune(strings.ToLower(text))
	for i := 0; i < len(runes); {
		start := i
		if unicode.Is(unicode.Han, runes[i]) {
			for i < len(runes) && unicode.Is(unicode.Han, runes[i]) {
				i++
			}
			if i-start == 1 {
				appendWord(string(runes[start:i]))
			}
			for j := start; j+1 < i; j++ {
				appendWord(string(runes[j : j+2]))
			}
		} else {
			for i < len(runes) && !unicode.Is(unicode.Han, runes[i]) {
				i++
			}
			for _, word := range codePattern.FindAllString(string(runes[start:i]), -1) {
				if len(word) <= 64 && strings.ContainsFunc(word, unicode.IsLetter) &&
					(len([]rune(word)) > 1 || strings.Contains("crx", word)) {
					appendWord(word)
				}
			}
		}
	}
	return words
}
