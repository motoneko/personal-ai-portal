package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestFMHYMarkdownLinks(t *testing.T) {
	source := "# ► Tools\n## ▷ Development\n* ⭐ **[Tool](https://example.com/a_(b))**, [Mirror](https://mirror.example/) - **Great** tool with `code`\n* [Tool](https://example.com/a_(b)) - duplicate\n* [Bad](javascript:alert(1))\n* **Note** - [Reference](https://example.com/note)\n```\n* [Code](https://example.com/code)\n```\n* [Local](/other/test) - <script>markup</script>\n"
	entries := parseFMHY("developer-tools", source)
	if len(entries) != 2 {
		t.Fatalf("entries: %+v", entries)
	}
	e := entries[0]
	if e.Title != "Tool" || e.URL != "https://example.com/a_(b)" || !e.Starred || e.Section != "Tools / Development" || len(e.Links) != 1 || strings.Contains(e.Description, "**") {
		t.Fatalf("entry: %+v", e)
	}
	if entries[1].URL != "https://fmhy.net/other/test" || strings.Contains(entries[1].Description, "<script>") {
		t.Fatal(entries[1])
	}
	if parseFMHY("developer-tools", strings.ReplaceAll(source, "[Tool]", "[Renamed]"))[0].ID != e.ID {
		t.Fatal("ID changed with title")
	}
	for _, raw := range []string{"javascript:alert(1)", "data:text/html,abc", "https://user:secret@example.com", "http://", "https://bad\n.example"} {
		if fmhyURL(raw) != "" {
			t.Errorf("accepted %q", raw)
		}
	}
}
func fmhyFixture(t *testing.T, a *app) *fmhyLibrary {
	t.Helper()
	m := a.fmhyLibrary()
	s := &fmhySnapshot{Commit: strings.Repeat("a", 40), Updated: time.Now(), Categories: []fmhyCategory{{ID: "ai", Name: "AI", Count: 80}}}
	for i := 0; i < 80; i++ {
		s.Entries = append(s.Entries, fmhyEntry{ID: digest(fmt.Sprint(i)), Title: fmt.Sprintf("Tool %02d", i), Category: "ai", Section: "Tools", Description: "Python tools", URL: "https://example.com", Starred: i%2 == 0, Links: []fmhyLink{}})
	}
	m.snapshot = s
	m.attempted = time.Now()
	return m
}
func TestFMHYPrivacyFiltersAndFavorites(t *testing.T) {
	a := testApp(t)
	m := fmhyFixture(t, a)
	if w := request(a, "GET", "/portal-api/fmhy", "", nil, ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
	c := loginCookie(t, a)
	for _, p := range []string{"/fmhy", "/fmhy/"} {
		w := request(a, "GET", p, "", nil, "")
		if strings.Contains(w.Body.String(), "FMHY") || w.Code != 200 {
			t.Fatal("private page leak", p, w.Code)
		}
	}
	if w := request(a, "GET", "/fmhy/", "", c, ""); w.Code != 200 {
		t.Fatal("route", w.Code)
	}
	var result struct {
		Total int         `json:"total"`
		Items []fmhyEntry `json:"items"`
	}
	w := request(a, "GET", "/portal-api/fmhy?category=ai&starred=1&page=2&q=python", "", c, "")
	if e := json.Unmarshal(w.Body.Bytes(), &result); e != nil || result.Total != 40 || len(result.Items) != 4 {
		t.Fatal(w.Body.String(), e)
	}
	body := fmt.Sprintf(`{"id":%q,"favorite":true}`, m.snapshot.Entries[0].ID)
	if w = request(a, "POST", "/portal-api/fmhy/favorite", body, c, "https://evil.test"); w.Code != 403 {
		t.Fatal("CSRF", w.Code)
	}
	if w = request(a, "POST", "/portal-api/fmhy/favorite", body, c, a.origin); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	w = request(a, "GET", "/portal-api/fmhy?favorites=1", "", c, "")
	json.Unmarshal(w.Body.Bytes(), &result)
	if result.Total != 1 || !result.Items[0].Favorite {
		t.Fatal(w.Body.String())
	}
	fresh := &app{db: a.db}
	saved, e := fmhyFavorites(fresh.db)
	if e != nil || !saved[m.snapshot.Entries[0].ID] {
		t.Fatal("favorite persistence")
	}
	if w = request(a, "POST", "/portal-api/fmhy/favorite", `{"id":"missing","favorite":true}`, c, a.origin); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if w = request(a, "POST", "/portal-api/fmhy/favorite", strings.Replace(body, "true", "false", 1), c, a.origin); w.Code != 200 {
		t.Fatal(w.Code)
	}
}

type fmhyTransport func(*http.Request) (*http.Response, error)

func (f fmhyTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestFMHYSyncPersistsAndKeepsLastGood(t *testing.T) {
	a := testApp(t)
	m := a.fmhyLibrary()
	calls := 0
	m.client = &http.Client{Transport: fmhyTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		w := httptest.NewRecorder()
		if r.URL.Host == "api.github.com" {
			fmt.Fprintf(w, `{"sha":%q}`, strings.Repeat("b", 40))
		} else if r.URL.Host == "raw.githubusercontent.com" && strings.Contains(r.URL.Path, strings.Repeat("b", 40)) {
			fmt.Fprint(w, "# Tools\n* [Example](https://example.com) - Demo")
		} else {
			t.Errorf("unexpected URL %s", r.URL)
			w.WriteHeader(500)
		}
		if r.Header.Get("Authorization") != "" {
			t.Error("unexpected credentials")
		}
		return w.Result(), nil
	})}
	a.refreshFMHY(true)
	wait := func() {
		t.Helper()
		deadline := time.Now().Add(3 * time.Second)
		for time.Now().Before(deadline) {
			m.mu.RLock()
			busy := m.refreshing
			m.mu.RUnlock()
			if !busy {
				return
			}
			time.Sleep(5 * time.Millisecond)
		}
		t.Fatal("sync timeout")
	}
	wait()
	m.mu.RLock()
	snapshot := m.snapshot
	m.mu.RUnlock()
	if snapshot == nil || len(snapshot.Entries) != len(fmhyCategories) {
		t.Fatal("sync failed")
	}
	recovered := (&app{db: a.db}).fmhyLibrary()
	if recovered.snapshot == nil || recovered.snapshot.Commit != snapshot.Commit {
		t.Fatal("cache did not persist")
	}
	a.refreshFMHY(true)
	wait()
	if calls != len(fmhyCategories)+1 {
		t.Fatal("cooldown ignored")
	}
	m.mu.Lock()
	m.attempted = time.Time{}
	m.client = &http.Client{Transport: fmhyTransport(func(r *http.Request) (*http.Response, error) { return nil, fmt.Errorf("private failure detail") })}
	m.mu.Unlock()
	a.refreshFMHY(true)
	wait()
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.snapshot != snapshot || m.error == "" || strings.Contains(m.error, "private") {
		t.Fatal("last good cache/error boundary")
	}
}
func TestFMHYSourceBounds(t *testing.T) {
	m := &fmhyLibrary{client: &http.Client{Transport: fmhyTransport(func(r *http.Request) (*http.Response, error) {
		w := httptest.NewRecorder()
		w.WriteString(strings.Repeat("x", 100))
		return w.Result(), nil
	})}}
	if _, e := m.fetch(context.Background(), "https://example.com", 20); e == nil {
		t.Fatal("unbounded response")
	}
}
