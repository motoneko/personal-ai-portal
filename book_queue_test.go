package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestFinderQueue(t *testing.T) {
	t.Setenv("PORTAL_DB", filepath.Join(t.TempDir(), "test.db"))
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "https://library.example")
	t.Setenv("PORTAL_ZLIBRARY_USER_ID", "123")
	t.Setenv("PORTAL_ZLIBRARY_USER_KEY", "fixture-key")
	a := testApp(t)
	c := loginCookie(t, a)
	for _, route := range []string{"queue", "history"} {
		if request(a, "GET", "/portal-api/books/"+route, "", nil, "").Code != 401 || request(a, "POST", "/portal-api/books/"+route, "{}", c, "https://foreign.example").Code != 403 {
			t.Fatal("missing website access controls")
		}
	}
	call := func(method, route, body string, want int) string {
		t.Helper()
		w := request(a, method, "/portal-api/books/"+route, body, c, a.origin)
		if w.Code != want {
			t.Fatalf("unexpected %s %d %s", route, w.Code, w.Body.String())
		}
		checkPrivate(t, w.Body.String())
		return w.Body.String()
	}
	var count atomic.Int32
	start, release := make(chan struct{}), make(chan struct{})
	defer func() {
		select {
		case <-release:
		default:
			close(release)
		}
	}()
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		checkBookCookies(t, r)
		switch r.URL.Path {
		case "/eapi/book/search":
			if r.FormValue("page") == "2" {
				return bookResponse(`{"pagination":{"total_pages":"2"},"books":[{"id":4,"title":"Next","extension":"epub","hash":"aba4","filesize":null}]}`), nil
			}
			if r.FormValue("page") != "1" || r.FormValue("limit") != "25" {
				t.Error("invalid paging")
			}
			return bookResponse(`{"pagination":{"total_pages":2},"books":[{"id":1,"hash":"aaa1","title":"First","author":"Example","year":"2023","publisher":"Press","translator":"Example","description":"Intro","extension":"txt","filesize":"4512"},{"id":2,"hash":"aaa2","title":"Second","year":2011,"filesize":50,"extension":"txt"},{"id":3,"hash":"aaa3","title":"Last","year":null,"filesize":"N/A","extension":"txt"}]}`), nil
		case "/eapi/book/1/aaa1/file":
			if count.Add(1) == 1 {
				close(start)
			}
			<-release
			return bookResponse(`{"file":{"downloadLink":"/sample.txt"}}`), nil
		case "/sample.txt":
			return bookResponse("example text"), nil
		case "/eapi/book/3/aaa3/file":
			count.Add(1)
			return nil, io.ErrUnexpectedEOF
		}
		t.Errorf("unexpected request %s", r.URL.Path)
		return nil, io.EOF
	})
	call("POST", "search", `{"source":"zlibrary","query":"query","page":101}`, 400)
	search := func(page int) catalogPage {
		var p catalogPage
		if json.Unmarshal([]byte(call("POST", "search", fmt.Sprintf(`{"source":"zlibrary","query":"query","page":%d}`, page), 200)), &p) != nil || p.Page != page {
			t.Fatal("invalid page response")
		}
		return p
	}
	page := search(1)
	if !page.More || len(page.Books) != 3 {
		t.Fatal("missing first page")
	}
	b := page.Books[0]
	if b.Bytes != 4512 || b.Year != 2023 || b.Publisher != "Press" || b.Translator != "Example" || b.Description != "Intro" || b.ExpiresAt <= time.Now().UnixMilli() || b.Version == "" || page.Books[1].Year != 2011 || page.Books[2].Bytes != 0 {
		t.Fatal("bad metadata")
	}
	if second := search(2); second.More || second.Books[0].Title != "Next" {
		t.Fatal("wrong last page")
	}
	if call("GET", "history", "", 200) != "[\"query\"]\n" {
		t.Fatal("unexpected history")
	}
	payload, _ := json.Marshal(map[string]any{"items": page.Books})
	bad := page.Books[0]
	bad.Version = "wrong"
	altered, _ := json.Marshal(map[string]any{"items": []discovery{page.Books[1], bad}})
	call("POST", "queue", string(altered), 409)
	snapshot := func() []bookJob {
		var rows []bookJob
		if err := json.Unmarshal([]byte(call("GET", "queue", "", 200)), &rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	if len(snapshot()) != 0 {
		t.Fatal("partial submission")
	}
	call("POST", "queue", string(payload), 200)
	select {
	case <-start:
	case <-time.After(3 * time.Second):
		t.Fatal("worker did not start")
	}
	call("POST", "queue", string(payload), 200)
	rows := snapshot()
	if len(rows) != 3 || rows[0].State != "running" || rows[1].State != "waiting" {
		t.Fatal("not queued serially")
	}
	call("POST", "queue", fmt.Sprintf(`{"cancel":%q}`, page.Books[1].Key), 200)
	close(release)
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		rows = snapshot()
		if len(rows) == 2 && rows[1].State == "failed" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if len(rows) != 2 || rows[0].State != "done" || rows[1].State != "failed" || count.Load() != 2 {
		t.Fatal("worker reordered or replayed requests")
	}
	if !search(1).Books[0].Added {
		t.Fatal("background book not readable")
	}
	call("POST", "queue", `{"clear":true}`, 200)
	if len(snapshot()) != 0 {
		t.Fatal("clear")
	}
	a.sources.mu.Lock()
	old := a.sources.results[b.Key]
	old.expires = time.Now().Add(-time.Hour)
	a.sources.results[b.Key] = old
	a.sources.mu.Unlock()
	call("POST", "queue", string(payload), 409)
	for i := 0; i < 14; i++ {
		a.rememberBookSearch(fmt.Sprint(i))
	}
	a.rememberBookSearch("4")
	var history []string
	if json.Unmarshal([]byte(call("GET", "history", "", 200)), &history) != nil || len(history) != 12 || history[0] != "4" {
		t.Fatal("missing search history limit or order")
	}
	if json.Unmarshal([]byte(call("DELETE", "history", `{"term":"4"}`, 200)), &history) != nil || len(history) != 11 {
		t.Fatal("delete search")
	}
	if call("DELETE", "history", `{"all":true}`, 200) != "[]\n" {
		t.Fatal("clear search history")
	}
}
