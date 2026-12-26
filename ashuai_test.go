package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

const comicFixture = "https://img.guazicdn.com/th/comics/chapters/12/34/1_1.webp"

func TestAshuaiShelfAndReading(t *testing.T) {
	a := testApp(t)
	const base = "/portal-api/ashuai/"
	if w := request(a, "GET", "/ashuai/", "", nil, ""); w.Code != 200 || strings.Contains(w.Body.String(), "阿衰") {
		t.Fatal("anonymous page leaked title")
	}
	for _, path := range []string{"state", "volumes", "volumes/11", "volumes/11/1"} {
		if w := request(a, "GET", base+path, "", nil, ""); w.Code != 401 {
			t.Fatal(path, w.Code)
		}
	}
	cookie := loginCookie(t, a)
	calls := 0
	a.ashuai.transport = fmhyTransport(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Method != "GET" {
			t.Fatal("forwarded browser request")
		}
		var body string
		switch r.URL.String() {
		case ashuaiOrigin + "/comic.php?id=10755":
			body = "<a href='/chapter.php?id=99'>第09卷(一)</a><section data-chapter-list><a href='/chapter.php?id=12'>第01卷(二)</a><a href='/chapter.php?id=11'>第01卷(一)</a><a href='/chapter.php?id=11'>第01卷(一)</a><a href='//example.org'>第01卷(三)</a></section>"
		case ashuaiOrigin + "/chapter.php?id=11":
			body = "<section data-reader-images><img src='" + comicFixture + "' alt='阿衰 第01卷(一) 第1页' data-page='1'></section>"
		case comicFixture:
			body = "\xff\xd8\xff\xe0sample"
		default:
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	get := func(path string) string {
		w := request(a, "GET", base+path, "", cookie, "")
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code, w.Body.String())
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := get("volumes"); got != "[{\"id\":\"11\",\"title\":\"第01卷(一)\"},{\"id\":\"12\",\"title\":\"第01卷(二)\"}]" {
		t.Fatal(got)
	}
	if got := get("volumes/11"); got != "{\"count\":1}" {
		t.Fatal(got)
	}
	if w := request(a, "GET", base+"volumes/11/1", "", cookie, ""); w.Code != 200 || w.Header().Get("Content-Type") != "image/jpeg" || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code, w.Header())
	}
	for _, path := range []string{"volumes/11/0", "volumes/11/2", "volumes/11/1/2", "volumes/99", "invalid/11", "volumes/https://example.org"} {
		if w := request(a, "GET", base+path, "", cookie, ""); w.Code != 404 {
			t.Fatal(path, w.Code)
		}
	}
	if calls != 3 {
		t.Fatalf("unexpected request count %d", calls)
	}
	var p = comicPosition{Book: "volumes", ID: "11", Page: 1, Total: 6, Fraction: .2}
	post := func(status int) {
		body, _ := json.Marshal(p)
		if w := request(a, "POST", base+"state", string(body), cookie, a.origin); w.Code != status {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if w := request(a, "POST", base+"state", "{}", cookie, "https://other.test"); w.Code != 403 {
		t.Fatal(w.Code)
	}
	post(200)
	p.Bookmark = true
	post(200)
	p.Bookmark = false
	p.Page = 5
	post(200)
	var saved []comicPosition
	if err := json.Unmarshal([]byte(get("state")), &saved); err != nil || len(saved) != 2 {
		t.Fatal(err, saved)
	}
	p.Page = 1
	p.Bookmark = true
	p.Remove = true
	post(200)
	if err := json.Unmarshal([]byte(get("state")), &saved); err != nil || len(saved) != 1 || saved[0].Page != 5 || saved[0].Fraction != .2 || saved[0].Bookmark {
		t.Fatal(err, saved)
	}
	p.Bookmark = false
	post(400)
	p.Remove = false
	p.Fraction = 1.1
	post(400)
	p.Fraction = 0
	p.Page = 9
	post(400)
	p.Page = 1
	p.ID = "99"
	post(400)

	entry, _ := a.ashuai.catalogs.Load("volumes")
	entry.(*comicCatalog).refresh = time.Time{}
	a.ashuai.transport = fmhyTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://other.test"}}, Body: http.NoBody}, nil
	})
	if !strings.Contains(get("volumes"), "第01卷") {
		t.Fatal("lost last good catalog")
	}
	if w := request(a, "GET", base+"volumes/11/1", "", cookie, ""); w.Code != 502 {
		t.Fatal(w.Code)
	}
}

func TestAshuaiRejectsUnexpectedContent(t *testing.T) {
	for _, test := range []struct{ src, number, name string }{
		{"https://example.org/image.png", "1", "第1期"},
		{comicFixture + "?other=1", "1", "第1期"},
		{comicFixture, "2", "第1期"},
		{comicFixture, "1", "第2期"},
	} {
		lib := &ashuaiLibrary{transport: fmhyTransport(func(r *http.Request) (*http.Response, error) {
			body := "<section data-reader-images><img src='" + test.src + "' alt='阿衰 " + test.name + " 第1页' data-page='" + test.number + "'></section>"
			return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}
		if len(lib.manifest(t.Context(), comicChapter{ID: "11", Title: "第1期"})) != 0 {
			t.Fatal(test)
		}
	}
}
