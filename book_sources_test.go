package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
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
	var gz, epub bytes.Buffer
	cw := gzip.NewWriter(&gz)
	io.WriteString(cw, "Text#,Type,Issued,Title,Language,Authors\n2,Text,2000,補紅樓夢,zh,Author\n123,Text,2002,紅樓夢,zh,Author\n")
	cw.Close()
	z := zip.NewWriter(&epub)
	for file, content := range map[string]string{
		"META-INF/container.xml": "<container><rootfiles><rootfile full-path='book.opf'/></rootfiles></container>",
		"book.opf":               "<package><manifest><item id='i' href='body.xhtml'/></manifest><spine><itemref idref='i'/></spine></package>",
		"body.xhtml":             "<p>正文</p>",
	} {
		f, e := z.Create(file)
		if e != nil {
			t.Fatal(e)
		}
		io.WriteString(f, content)
	}
	z.Close()
	feed, books := 0, 0
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Remix-Userkey") != "" || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected credentials")
		}
		switch r.URL.String() {
		case catalogURL:
			feed++
			return bookResponse(gz.String()), nil
		case ebookMirror + "123/pg123-images-3.epub":
			books++
			return bookResponse(epub.String()), nil
		default:
			t.Fatal("unexpected origin")
		}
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
	post("search", `{"source":"gutenberg","query":"  "}`, 400)
	post("search", `{"source":"unknown","query":"test"}`, 400)
	for i := 0; i < 2; i++ {
		var entries []discovery
		data := post("search", `{"source":"gutenberg","query":"红楼梦"}`, 200)
		if json.Unmarshal([]byte(data), &entries) != nil || len(entries) != 2 || entries[0].Title != "紅樓夢" || entries[0].Added != (i == 1) {
			t.Fatal(data)
		}
		key := `{"key":"` + entries[0].Key + `"}`
		if i == 0 {
			post("acquire", key, 201)
		} else {
			post("acquire", key, 409)
		}
	}
	if feed != 1 || books != 1 {
		t.Fatal("unexpected number of remote requests", feed, books)
	}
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
	a.sources.transport = sourceTransport(func(r *http.Request) (*http.Response, error) {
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
	if code := get(); code != 502 {
		t.Fatal(code)
	}
	allowed = true
	if code := get(); code != 201 {
		t.Fatal(code)
	}
}
