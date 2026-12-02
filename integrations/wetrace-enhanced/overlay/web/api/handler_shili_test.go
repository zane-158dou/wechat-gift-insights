package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/spf13/viper"
)

func TestShiliModel(t *testing.T) {
	var calls, redirected atomic.Int32
	sink := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { redirected.Add(1) }))
	defer sink.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/private/chat/completions" || r.Header.Get("Authorization") != "Bearer mock-key" {
			t.Error("unexpected provider request")
		}
		var req struct {
			Model    string
			Messages []struct{ Role, Content string }
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != "demo" || len(req.Messages) != 1 {
			t.Error("invalid provider body")
			return
		}
		switch req.Messages[0].Content {
		case "redirect":
			http.Redirect(w, r, sink.URL, 307)
		case "fail":
			http.Error(w, "mock-key private-payload", 401)
		case "large":
			io.WriteString(w, strings.Repeat("x", shiliLimit+1))
		default:
			io.WriteString(w, `{"choices":[{"message":{"content":"done"}}]}`)
		}
	}))
	defer provider.Close()
	a := API{Conf: &Config{AIEnabled: true, AIAPIKey: "mock-key", AIModel: "demo", AIBaseURL: provider.URL + "/private"}}
	router := gin.New()
	const path = "/api/v1/shili/model"
	router.GET(path, a.GetShiliModel)
	router.POST(path, a.AnalyzeShiliModel)
	router.POST("/settings", a.UpdateAIConfig)
	request := func(method, path, body string) *http.Request {
		r := httptest.NewRequest(method, "http://localhost:8123"+path, strings.NewReader(body))
		r.RemoteAddr = "127.0.0.1:1234"
		return r
	}
	serve := func(r *http.Request) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	get := func() string {
		w := serve(request("GET", path, ""))
		if w.Code != 200 || !strings.Contains(w.Body.String(), provider.URL) || strings.Contains(w.Body.String(), "private") || strings.Contains(w.Body.String(), "mock-key") {
			t.Fatal("unsafe metadata")
		}
		return w.Header().Get("ETag")
	}
	tag := get()
	body := fmt.Sprintf(`{"consent":true,"model":"demo","endpoint":%q,"messages":[{"role":"user","content":"private-payload"}]}`, provider.URL)
	post := func(b string) *http.Request {
		r := request("POST", path, b)
		r.Header.Set("Origin", "http://localhost:8123")
		r.Header.Set("If-Match", tag)
		r.Header.Set("X-Shili-Intent", "analyze")
		r.Header.Set("Content-Type", "application/json")
		return r
	}
	for _, tc := range []struct {
		name, b, header, value string
		code                   int
	}{
		{"consent", strings.Replace(body, "true", "false", 1), "", "", 403}, {"model", strings.Replace(body, "demo", "changed", 1), "", "", 409}, {"endpoint", strings.Replace(body, provider.URL, sink.URL, 1), "", "", 409}, {"origin", body, "Origin", "http://localhost:9123", 403}, {"intent", body, "X-Shili-Intent", "", 403}, {"media", body, "Content-Type", "text/plain", 415}, {"revision", body, "If-Match", "old", 409}, {"size", strings.Repeat("x", shiliLimit+1), "", "", 413},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := post(tc.b)
			if tc.header != "" {
				r.Header.Set(tc.header, tc.value)
			}
			if w := serve(r); w.Code != tc.code || calls.Load() != 0 {
				t.Fatalf("status %d; calls %d", w.Code, calls.Load())
			}
		})
	}
	r := post(body)
	ctx, cancel := context.WithCancel(r.Context())
	cancel()
	if w := serve(r.WithContext(ctx)); w.Code != 502 || calls.Load() != 0 {
		t.Fatal("canceled call")
	}
	if w := serve(post(body)); w.Code != 200 || w.Body.String() != `{"success":true,"data":{"content":"done"}}` || calls.Load() != 1 {
		t.Fatal("expected exactly one successful completion")
	}
	for _, kind := range []string{"fail", "redirect", "large"} {
		w := serve(post(strings.Replace(body, "private-payload", kind, 1)))
		if w.Code != 502 || strings.Contains(w.Body.String(), "mock-key") || strings.Contains(w.Body.String(), "private-payload") || redirected.Load() != 0 {
			t.Fatal("unsafe failure", kind)
		}
	}
	viper.SetConfigFile(filepath.Join(t.TempDir(), "mock.json"))
	t.Cleanup(viper.Reset)
	settings := fmt.Sprintf(`{"enabled":true,"provider":"other","base_url":%q,"model":"demo","api_key":"mock-key"}`, provider.URL+"/private")
	if w := serve(request("POST", "/settings", settings)); w.Code != 200 {
		t.Fatal("mock settings update failed")
	}
	before := calls.Load()
	if w := serve(post(body)); w.Code != 409 || calls.Load() != before {
		t.Fatal("stale consent accepted")
	}
	tag = get()
	if w := serve(post(body)); w.Code != 200 || calls.Load() != before+1 {
		t.Fatal("renewed consent failed")
	}
	if w := serve(request("POST", "/settings", `{"enabled":false}`)); w.Code != 200 {
		t.Fatal("disable failed")
	}
	getDisabled := serve(request("GET", path, ""))
	tag = getDisabled.Header().Get("ETag")
	if !strings.Contains(getDisabled.Body.String(), `"enabled":false`) || serve(post(body)).Code != 409 || calls.Load() != before+1 {
		t.Fatal("disabled provider called")
	}
}
