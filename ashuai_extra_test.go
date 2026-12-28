package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"golang.org/x/net/html"
)

const extraSample = "https://img.testrainshine.top/prod/74/74291/123/"
const extraPage = "<span class='chapter-ii'>31册</span><div class='chapter-content'>" +
	"<img class='lazy-img' data-original='" + extraSample + "1_abcdef.jpg'>" +
	"<img class='lazy-img' data-original='" + extraSample + "2_abcdef.jpg'></div>"

func TestAdditionalShelf(t *testing.T) {
	a := testApp(t)
	const base = "/portal-api/ashuai/"
	for _, path := range []string{"more", "volumes/n17", "issues/n18"} {
		if w := request(a, "GET", base+path, "", nil, ""); w.Code != 401 {
			t.Fatal(path, w.Code)
		}
	}
	c := loginCookie(t, a)
	calls := 0
	a.ashuai.transport = fmhyTransport(func(r *http.Request) (*http.Response, error) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Fatal("credential forwarded")
		}
		calls++
		var body string
		switch r.URL.String() {
		case extraOrigin:
			// GBK 31册 with a nested icon. Duplicate, overlapping and malformed links must be ignored.
			body = "<meta charset='gbk'><a href='cha12.html'>32\xb2\xe1</a><ul class='chapter-list clearfix'>" +
				"<li><a href='cha16.html'>30\xb2\xe1</a></li><li><a href='cha17.html'><span></span>31\xb2\xe1</a></li>" +
				"<li><a href='cha17.html'>32\xb2\xe1</a></li><li><a href='cha19.html'>31\xb2\xe1</a></li>" +
				"<li><a href='cha21.html'>167\xc6\xda</a></li><li><a href='cha18.html'>168\xc6\xda</a></li>" +
				"<li><a href='//example.com/cha19.html'>32\xb2\xe1</a></li></ul>"
		case extraOrigin + "cha17.html":
			body = "<meta charset='utf-8'>" + extraPage
		default:
			t.Fatalf("unlisted document or image fetched: %s", r.URL)
		}
		return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader(body))}, nil
	})
	get := func(path string, status int) string {
		w := request(a, "GET", base+path, "", c, "")
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal(path, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	var books map[string][]comicChapter
	if err := json.Unmarshal([]byte(get("more", 200)), &books); err != nil || len(books["volumes"]) != 1 || len(books["issues"]) != 1 || books["volumes"][0] != (comicChapter{"n17", "第31册"}) || books["issues"][0].Title != "第168期" {
		t.Fatal(err, books)
	}
	for _, path := range []string{"volumes/n18", "issues/n17", "volumes/n17/1", "volumes/n99", "more/n17"} {
		get(path, 404)
	}
	var m struct {
		Count  int
		Images []string
	}
	if err := json.Unmarshal([]byte(get("volumes/n17", 200)), &m); err != nil || m.Count != 2 || len(m.Images) != 2 || m.Images[1] != extraSample+"2_abcdef.jpg" {
		t.Fatal(err, m)
	}
	get("volumes/n17", 200)
	for _, book := range []string{"issues", "volumes"} {
		w := request(a, "POST", base+"state", `{"book":"`+book+`","id":"n17","page":2,"total":2,"bookmark":true}`, c, a.origin)
		if book == "issues" && w.Code != 400 || book == "volumes" && w.Code != 200 {
			t.Fatal(book, w.Code)
		}
	}
	if !strings.Contains(get("state", 200), "n17") || calls != 2 {
		t.Fatal("progress or cache", calls)
	}
}

func TestExtraPagesValidation(t *testing.T) {
	for _, s := range []string{
		strings.Replace(extraPage, "31册", "32册", 1),
		strings.Replace(extraPage, "2_abcdef", "3_abcdef", 1),
		strings.Replace(extraPage, "img.testrainshine.top", "example.org", 1),
		strings.Replace(extraPage, "/74291/", "/74292/", 1),
		strings.Replace(extraPage, "/123/", "/321/", 1),
		strings.Replace(extraPage, ".jpg", ".jpg?redirect=x", 1),
	} {
		doc, err := html.Parse(strings.NewReader(s))
		if err != nil || len(extraPages(doc, "第31册")) != 0 {
			t.Fatal(s, err)
		}
	}
}
