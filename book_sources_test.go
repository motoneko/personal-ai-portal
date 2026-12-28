package main

import (
	"encoding/json"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

type sourceTransport func(*http.Request) (*http.Response, error)

func (f sourceTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func bookResponse(body string) *http.Response {
	return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), ContentLength: int64(len(body))}
}
func TestBookMigration(t *testing.T) {
	a := testApp(t)
	if _, err := a.db.Exec(`INSERT INTO library_books(id,kind,title,shelf) VALUES ('lotus','classic','爱莲说','散文'),('peach','classic','桃花源记','散文'),('poems','classic','唐诗八首','诗词'),('imported','txt','爱莲说','个人')`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if _, err := a.db.Exec(booksSchema); err != nil {
			t.Fatal(err)
		}
		var ids string
		if err := a.db.QueryRow("SELECT group_concat(id,',') FROM (SELECT id FROM library_books ORDER BY id)").Scan(&ids); err != nil || ids != "ashuai,imported" {
			t.Fatal(err, ids)
		}
	}
}
func TestBookDiscovery(t *testing.T) {
	t.Setenv("PORTAL_DB", filepath.Join(t.TempDir(), "db"))
	a := testApp(t)
	c := loginCookie(t, a)
	a.sources.transport = sourceTransport(func(*http.Request) (*http.Response, error) {
		t.Fatal("unexpected outbound request")
		return nil, io.EOF
	})
	post := func(route, body string, code int) string {
		t.Helper()
		w := request(a, "POST", "/portal-api/books/"+route, body, c, a.origin)
		if w.Code != code {
			t.Fatal(w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	post("acquire", `{"key":"https://example.org/invalid.epub"}`, 404)
	post("search", `{"source":"gutenberg","query":"test"}`, 400)
	post("search", `{"source":"zlibrary","query":" "}`, 400)
	post("search", `{"source":"unknown","query":"test"}`, 400)
}
func TestBooksAuthorizedSource(t *testing.T) {
	t.Setenv("PORTAL_DB", filepath.Join(t.TempDir(), "db"))
	a := testApp(t)
	c := loginCookie(t, a)
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "")
	t.Setenv("PORTAL_ZLIBRARY_USER_ID", "reader")
	t.Setenv("PORTAL_ZLIBRARY_USER_KEY", "fixture-only")
	search := func() (string, int) {
		w := request(a, "POST", "/portal-api/books/search", `{"source":"zlibrary","query":"Sample"}`, c, a.origin)
		return w.Body.String(), w.Code
	}
	if _, code := search(); code != 409 {
		t.Fatal(code)
	}
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "https://library.example")
	allowed := false
	downloads := 0
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		checkBookCookies(t, r)
		if r.URL.Host != "library.example" || r.Header.Get("Remix-Userkey") != "fixture-only" {
			t.Fatal("wrong origin or no authorization")
		}
		switch r.URL.Path {
		case "/eapi/book/search":
			if r.Method != "POST" || r.FormValue("message") != "Sample" {
				t.Fatal("query")
			}
			return bookResponse(`{"books":[{"id":42,"hash":"a123bc","extension":"txt","title":"Sample","author":"Author","language":"en"},{"id":55,"hash":"bad/path","extension":"pdf","title":"Bad"}]}`), nil
		case "/eapi/book/42/a123bc/file":
			if !allowed {
				return bookResponse(`{"file":{"downloadLink":"https://other.example/blocked"}}`), nil
			}
			return bookResponse(`{"file":{"downloadLink":"/example.txt"}}`), nil
		case "/example.txt":
			downloads++
			return bookResponse("Text book"), nil
		default:
			t.Fatal("unknown request")
		}
		return nil, io.EOF
	})
	res, code := search()
	var entries []discovery
	if code != 200 || strings.Contains(res, "fixture-only") || json.Unmarshal([]byte(res), &entries) != nil || len(entries) != 1 {
		t.Fatal("invalid source response")
	}
	get := func() int {
		return request(a, "POST", "/portal-api/books/acquire", `{"key":"`+entries[0].Key+`"}`, c, a.origin).Code
	}
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "https://changed.example")
	if code := get(); code != 409 {
		t.Fatal(code)
	}
	t.Setenv("PORTAL_ZLIBRARY_ORIGIN", "https://library.example")
	if code := get(); code != 502 {
		t.Fatal(code)
	}
	allowed = true
	if code := get(); code != 201 {
		t.Fatal(code)
	}
	res, code = search()
	if code != 200 || json.Unmarshal([]byte(res), &entries) != nil || len(entries) != 1 || !entries[0].Added || get() != 409 || downloads != 1 {
		t.Fatal("duplicate book")
	}
}
