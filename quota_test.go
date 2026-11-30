package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

type quotaFixture struct {
	app          *app
	cookie       *http.Cookie
	credits      atomic.Int64
	posts        atomic.Int64
	responseCode atomic.Int64
}

func newQuotaFixture(t *testing.T) *quotaFixture {
	t.Helper()
	f := &quotaFixture{app: testApp(t)}
	f.credits.Store(3)
	f.responseCode.Store(200)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/accounts" {
			jsonOut(w, 200, map[string]any{"accounts": []map[string]any{{"id": 1, "name": "Test", "platform": "openai", "status": "active", "fiveHourRemaining": 20, "secret": "SHOULD-NOT-LEAK"}, {"id": 2, "name": "Other", "platform": "anthropic"}}})
			return
		}
		if r.Header.Get("x-api-key") != "test-scoped-secret" {
			t.Error("scoped server key missing")
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/api/v1/admin/openai/accounts/1/quota":
			if r.Method != "GET" {
				t.Error("quota read mutated upstream")
			}
			jsonOut(w, 200, map[string]any{"code": 0, "data": map[string]any{"email": "SHOULD-NOT-LEAK", "rate_limit_reset_credits": map[string]any{"available_count": f.credits.Load()}, "rate_limit": map[string]any{"primary_window": map[string]any{"used_percent": 80, "limit_window_seconds": 18000, "reset_at": 1800000000}}, "fetched_at": 1800000000}})
		case "/api/v1/admin/openai/accounts/1/reset-quota":
			if r.Method != "POST" {
				t.Error("wrong reset method")
			}
			f.posts.Add(1)
			status := int(f.responseCode.Load())
			if status != 200 {
				w.WriteHeader(status)
				fmt.Fprint(w, "SHOULD-NOT-LEAK test-scoped-secret")
				return
			}
			remaining := f.credits.Add(-1)
			jsonOut(w, 200, map[string]any{"code": 0, "data": map[string]any{"code": "success", "windows_reset": 2, "account": map[string]any{"credentials": "SHOULD-NOT-LEAK"}, "quota": map[string]any{"rate_limit_reset_credits": map[string]any{"available_count": remaining}}}})
		default:
			t.Errorf("unexpected privileged endpoint %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(upstream.Close)
	f.app.quota = upstream.URL
	f.app.upstream = upstream.URL
	f.app.quotaAdminKey = "test-scoped-secret"
	f.cookie = loginCookie(t, f.app)
	return f
}
func (f *quotaFixture) reset(id string) *httptest.ResponseRecorder {
	return request(f.app, "POST", "/portal-api/quota/1/reset", `{"requestId":"`+id+`"}`, f.cookie, f.app.origin)
}
func TestQuotaResetSuccessReplayAndPersistence(t *testing.T) {
	f := newQuotaFixture(t)
	r := request(f.app, "GET", "/portal-api/quota/1", "", f.cookie, "")
	if r.Code != 200 || !strings.Contains(r.Body.String(), `"availableResets":3`) || strings.Contains(r.Body.String(), "SHOULD-NOT") {
		t.Fatal("unsafe or incorrect quota projection", r.Code)
	}
	r = f.reset("first-request-0001")
	if r.Code != 200 || !strings.Contains(r.Body.String(), `"resetCount":1`) || !strings.Contains(r.Body.String(), `"availableResets":2`) || strings.Contains(r.Body.String(), "SHOULD-NOT") {
		t.Fatal("reset result", r.Code, r.Body.String())
	}
	r = f.reset("first-request-0001")
	if r.Code != 200 || f.posts.Load() != 1 {
		t.Fatal("duplicate spent another credit")
	}
	r = f.reset("second-request-002")
	if r.Code != 200 || f.posts.Load() != 2 {
		t.Fatal("second explicit reset failed")
	}
	r = request(f.app, "GET", "/portal-api/quota", "", f.cookie, "")
	if !strings.Contains(r.Body.String(), `"resetCount":2`) || strings.Contains(r.Body.String(), "SHOULD-NOT") {
		t.Fatal("overview count or privacy")
	}
	var file string
	var seq int
	var name string
	if err := f.app.db.QueryRow("PRAGMA database_list").Scan(&seq, &name, &file); err != nil {
		t.Fatal(err)
	}
	reopened, err := openDB(filepath.Clean(file))
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	count, state, err := (&app{db: reopened}).quotaResetStats(1)
	if err != nil || count != 2 || state != "" {
		t.Fatal("reset count did not survive database reopen", count, state, err)
	}
}
func TestQuotaResetAuthorizationAndNoCredit(t *testing.T) {
	f := newQuotaFixture(t)
	for _, tc := range []struct {
		path, origin string
		cookie       *http.Cookie
		want         int
	}{
		{"/portal-api/quota/1/reset", f.app.origin, nil, 401},
		{"/portal-api/quota/1/reset", "https://wrong.test", f.cookie, 403},
		{"/portal-api/quota/99/reset", f.app.origin, f.cookie, 404},
		{"/portal-api/quota/2/reset", f.app.origin, f.cookie, 404},
	} {
		r := request(f.app, "POST", tc.path, `{"requestId":"blocked-request-1"}`, tc.cookie, tc.origin)
		if r.Code != tc.want {
			t.Fatal(tc.path, r.Code, tc.want)
		}
	}
	f.credits.Store(0)
	r := f.reset("empty-credit-0001")
	if r.Code != 409 || f.posts.Load() != 0 {
		t.Fatal("empty account consumed credit")
	}
	r = f.reset("invalid")
	if r.Code != 400 {
		t.Fatal("invalid idempotency key accepted")
	}
	f.app.quotaAdminKey = ""
	r = f.reset("unconfigured-001")
	if r.Code != 503 || f.posts.Load() != 0 {
		t.Fatal("unconfigured admin endpoint called")
	}
}
func TestQuotaResetConcurrentReplay(t *testing.T) {
	f := newQuotaFixture(t)
	var group sync.WaitGroup
	for i := 0; i < 8; i++ {
		group.Add(1)
		go func() {
			defer group.Done()
			r := f.reset("parallel-request-1")
			if r.Code != 200 && r.Code != 409 {
				t.Errorf("unexpected concurrent result %d", r.Code)
			}
		}()
	}
	group.Wait()
	if f.posts.Load() != 1 {
		t.Fatal("duplicate reset consumption", f.posts.Load())
	}
	count, _, err := f.app.quotaResetStats(1)
	if err != nil || count != 1 {
		t.Fatal("duplicate count")
	}
}
func TestQuotaResetUncertainNeverAutomaticallyRetries(t *testing.T) {
	f := newQuotaFixture(t)
	f.responseCode.Store(502)
	r := f.reset("uncertain-request-1")
	if r.Code != 200 || !strings.Contains(r.Body.String(), `"status":"uncertain"`) || strings.Contains(r.Body.String(), "SHOULD-NOT") {
		t.Fatal("unknown result or secret leaked", r.Body.String())
	}
	f.responseCode.Store(200)
	f.reset("uncertain-request-1")
	r = f.reset("new-request-blocked")
	if r.Code != 409 || f.posts.Load() != 1 {
		t.Fatal("ambiguous result charged again")
	}
	n, state, err := f.app.quotaResetStats(1)
	if err != nil || n != 0 || state != "uncertain" {
		t.Fatal("uncertain result falsely counted", n, state)
	}
}
func TestQuotaResetRejectedDoesNotIncrement(t *testing.T) {
	f := newQuotaFixture(t)
	f.responseCode.Store(403)
	r := f.reset("rejected-request-1")
	if r.Code != 502 || strings.Contains(r.Body.String(), "secret") {
		t.Fatal("unsafe rejection")
	}
	n, state, _ := f.app.quotaResetStats(1)
	if n != 0 || state != "" {
		t.Fatal("rejection counted or locked account")
	}
	r = f.reset("rejected-request-1")
	var d map[string]any
	json.Unmarshal(r.Body.Bytes(), &d)
	if f.posts.Load() != 1 || d["status"] != "failed" {
		t.Fatal("replayed rejected reset")
	}
}
