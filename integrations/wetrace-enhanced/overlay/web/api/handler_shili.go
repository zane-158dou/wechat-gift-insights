package api

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/afumu/wetrace/internal/ai"
	"github.com/afumu/wetrace/web/transport"
	"github.com/gin-gonic/gin"
)

const shiliLimit = 1 << 20

func shiliLocal(host string) bool {
	return strings.EqualFold(host, "localhost") || net.ParseIP(host).IsLoopback()
}

func shiliUI(c *gin.Context) bool {
	r := c.Request
	peer, _, err := net.SplitHostPort(r.RemoteAddr)
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	origin := scheme + "://" + r.Host
	u, e := url.Parse(origin)
	origins := r.Header.Values("Origin")
	ok := err == nil && net.ParseIP(peer).IsLoopback() && e == nil && u.Host == r.Host && u.User == nil && shiliLocal(u.Hostname()) && (len(origins) == 1 && origins[0] == origin || r.Method == "GET" && len(origins) == 0)
	site := r.Header.Get("Sec-Fetch-Site")
	if !ok || (site != "" && site != "same-origin" && site != "none") {
		transport.SendError(c, 403, "Local same-origin UI required")
		return false
	}
	c.Header("Cache-Control", "no-store")
	return true
}

// Display only the origin. Never accept a destination or credentials from the caller.
func shiliEndpoint(base string) (*url.URL, string) {
	u, err := url.Parse(base)
	if err != nil || u.Hostname() == "" || u.Opaque != "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, ""
	}
	origin := u.Scheme + "://" + u.Host
	if u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || (u.Scheme == "http" && !shiliLocal(u.Hostname())) {
		return nil, origin
	}
	return u.JoinPath("chat/completions"), origin
}

func (a *API) GetShiliModel(c *gin.Context) {
	if !shiliUI(c) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.shiliRevision == "" {
		a.shiliRevision = `"` + rand.Text() + `"`
	}
	c.Header("ETag", a.shiliRevision)
	dest, origin := shiliEndpoint(a.Conf.AIBaseURL)
	transport.SendSuccess(c, gin.H{"enabled": a.Conf.AIEnabled && dest != nil && a.Conf.AIModel != "" && a.Conf.AIAPIKey != "", "model": a.Conf.AIModel, "endpoint": origin})
}

func (a *API) AnalyzeShiliModel(c *gin.Context) {
	if !shiliUI(c) {
		return
	}
	r := c.Request
	if r.Header.Get("X-Shili-Intent") != "analyze" {
		transport.SendError(c, 403, "Analysis intent required")
		return
	}
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "application/json" {
		transport.SendError(c, 415, "JSON required")
		return
	}
	controller := http.NewResponseController(c.Writer)
	if controller.SetReadDeadline(time.Now().Add(15*time.Second)) == nil {
		defer controller.SetReadDeadline(time.Time{})
	}
	raw, err := io.ReadAll(http.MaxBytesReader(c.Writer, r.Body, shiliLimit))
	if err != nil {
		var size *http.MaxBytesError
		if errors.As(err, &size) {
			transport.SendError(c, 413, "Request too large")
		} else {
			transport.BadRequest(c, "Invalid request")
		}
		return
	}
	var in struct {
		Consent  bool         `json:"consent"`
		Model    string       `json:"model"`
		Endpoint *string      `json:"endpoint"`
		Messages []ai.Message `json:"messages"`
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(&struct{}{}) != io.EOF {
		transport.BadRequest(c, "Invalid JSON request")
		return
	}
	if !in.Consent {
		transport.SendError(c, 403, "Consent required")
		return
	}
	if len(in.Messages) == 0 || len(in.Messages) > 256 {
		transport.BadRequest(c, "Invalid messages")
		return
	}
	for _, m := range in.Messages {
		if (m.Role != "user" && m.Role != "system" && m.Role != "assistant") || strings.TrimSpace(m.Content) == "" {
			transport.BadRequest(c, "Invalid message")
			return
		}
	}
	a.mu.Lock()
	enabled, model, key := a.Conf.AIEnabled, a.Conf.AIModel, a.Conf.AIAPIKey
	dest, origin := shiliEndpoint(a.Conf.AIBaseURL)
	rev := a.shiliRevision
	a.mu.Unlock()
	if !enabled || dest == nil || key == "" || model == "" {
		transport.SendError(c, 409, "AI unavailable")
		return
	}
	if rev == "" || rev != r.Header.Get("If-Match") || in.Model != model || (in.Endpoint != nil && *in.Endpoint != origin) {
		transport.SendError(c, 409, "Refresh settings and confirm consent again")
		return
	}
	body, err := json.Marshal(ai.ChatCompletionRequest{Model: model, Messages: in.Messages})
	if err != nil {
		transport.BadRequest(c, "Invalid messages")
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, dest.String(), bytes.NewReader(body))
	if err != nil {
		transport.SendError(c, 502, "Model request failed")
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	client := http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		transport.SendError(c, 502, "Model request failed")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		transport.SendError(c, 502, "Model request failed")
		return
	}
	reply, err := io.ReadAll(io.LimitReader(resp.Body, shiliLimit+1))
	var result ai.ChatCompletionResponse
	if err != nil || len(reply) > shiliLimit || json.Unmarshal(reply, &result) != nil || len(result.Choices) == 0 || strings.TrimSpace(result.Choices[0].Message.Content) == "" || strings.Contains(result.Choices[0].Message.Content, key) {
		transport.SendError(c, 502, "Invalid model response")
		return
	}
	out := gin.H{"content": result.Choices[0].Message.Content}
	var metrics struct {
		Usage *struct {
			Input  *int `json:"prompt_tokens"`
			Output *int `json:"completion_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal(reply, &metrics) == nil && metrics.Usage != nil && metrics.Usage.Input != nil && metrics.Usage.Output != nil && *metrics.Usage.Input >= 0 && *metrics.Usage.Output >= 0 {
		out["usage"] = gin.H{"prompt_tokens": *metrics.Usage.Input, "completion_tokens": *metrics.Usage.Output}
	}
	transport.SendSuccess(c, out)
}
