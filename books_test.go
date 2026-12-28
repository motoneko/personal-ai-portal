package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func bookUpload(a *app, c *http.Cookie, origin, name string, data []byte) *httptest.ResponseRecorder {
	r := httptest.NewRequest("POST", "/portal-api/books/import", bytes.NewReader(data))
	r.Header.Set("Origin", origin)
	r.Header.Set("Content-Type", "application/octet-stream")
	r.Header.Set("X-Book-Name", url.PathEscape(name))
	if c != nil {
		r.AddCookie(c)
	}
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	return w
}
func TestBooks(t *testing.T) {
	t.Setenv("PORTAL_DB", filepath.Join(t.TempDir(), "portal.db"))
	a := testApp(t)
	c := loginCookie(t, a)
	data := []byte("第一章\n书的内容")
	for _, tc := range []struct {
		name   string
		cookie *http.Cookie
		origin string
		code   int
	}{
		{"a.txt", nil, a.origin, 401}, {"b.txt", c, "https://other.example", 403},
		{"c.exe", c, a.origin, 400}, {"bad.epub", c, a.origin, 400}, {"fake.pdf", c, a.origin, 400}, {"bad.cbz", c, a.origin, 400},
	} {
		if w := bookUpload(a, tc.cookie, tc.origin, tc.name, data); w.Code != tc.code {
			t.Fatalf("%s: %v", tc.name, w.Code)
		}
	}
	w := bookUpload(a, c, a.origin, "../阿衰 第45卷.txt", data)
	var b libraryBook
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &b) != nil || b.Title != "阿衰 第45卷" || b.Shelf != "阿衰" {
		t.Fatal(w.Code, w.Body.String())
	}
	if entries, err := os.ReadDir(libraryDir()); err != nil || len(entries) != 1 || entries[0].Name() != b.ID {
		t.Fatal("stored invalid or user-supplied filename", err)
	}
	root := "/portal-api/books/"
	path := root + b.ID + "/"
	if request(a, "GET", path+"file", "", nil, "").Code != 401 {
		t.Fatal("file exposed")
	}
	if w := request(a, "GET", path+"file", "", c, ""); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), data) || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatal("original download failed")
	}
	post := func(p string, value libraryBook, want int) {
		t.Helper()
		body, _ := json.Marshal(value)
		if r := request(a, "POST", p, string(body), c, a.origin); r.Code != want {
			t.Fatal(p, r.Code, r.Body.String())
		}
	}
	post(path+"progress", libraryBook{Page: 5, Total: 3}, 400)
	post(path+"progress", libraryBook{Page: 2, Total: 3, Fraction: 0.5}, 200)
	for _, archived := range []bool{true, false} {
		b.Archived = archived
		b.Title = "更新后的书名"
		post(path+"edit", b, 200)
		var books []libraryBook
		w := request(a, "GET", "/portal-api/books", "", c, "")
		if json.Unmarshal(w.Body.Bytes(), &books) != nil || len(books) != 2 || books[0].Title != b.Title || books[0].Archived != archived || books[0].Fraction != 0.5 || books[0].Page != 2 {
			t.Fatal("archive lost progress", books)
		}
	}
	post(root+"ashuai/remove", libraryBook{ID: "ashuai"}, 400)
	if _, err := a.db.Exec("INSERT INTO ashuai_positions VALUES('issues','42',0,2,5,0,111),('issues','42',2,2,5,0,222)"); err != nil {
		t.Fatal(err)
	}
	var shelves []libraryBook
	if json.Unmarshal(request(a, "GET", "/portal-api/books", "", c, "").Body.Bytes(), &shelves) != nil || len(shelves) != 2 || shelves[1].ID != "ashuai" || shelves[1].Opened != 111 {
		t.Fatal("old comic reads must appear on the shelf independently from bookmarks")
	}
	post(path+"remove", libraryBook{ID: "other"}, 400)
	post(path+"remove", b, 200)
	if _, err := os.Stat(filepath.Join(libraryDir(), b.ID)); !os.IsNotExist(err) || request(a, "GET", path+"file", "", c, "").Code != 404 {
		t.Fatal("original not removed")
	}
}

func TestBookArchives(t *testing.T) {
	t.Setenv("PORTAL_DB", filepath.Join(t.TempDir(), "portal.db"))
	a := testApp(t)
	c := loginCookie(t, a)
	var pic bytes.Buffer
	if err := png.Encode(&pic, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	load := func(name string, files [][2]string) libraryBook {
		t.Helper()
		var buf bytes.Buffer
		z := zip.NewWriter(&buf)
		for _, pair := range files {
			f, err := z.Create(pair[0])
			if err != nil {
				t.Fatal(err)
			}
			if _, err = f.Write([]byte(pair[1])); err != nil {
				t.Fatal(err)
			}
		}
		if err := z.Close(); err != nil {
			t.Fatal(err)
		}
		w := bookUpload(a, c, a.origin, name, buf.Bytes())
		var b libraryBook
		if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &b) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return b
	}
	get := func(b libraryBook, part string) *httptest.ResponseRecorder {
		return request(a, "GET", "/portal-api/books/"+b.ID+"/"+part, "", c, "")
	}
	cbz := load("manga.cbz", [][2]string{{"10.png", "junk"}, {"2.png", pic.String()}, {"__MACOSX/1.png", "junk"}})
	if cbz.Total != 2 || cbz.Cover != 1 || !bytes.Equal(get(cbz, "page/1").Body.Bytes(), pic.Bytes()) || get(cbz, "page/2").Code != 422 || get(cbz, "page/3").Code != 404 {
		t.Fatal("incorrect page count, numeric ordering or content type validation")
	}
	epub := load("novel.epub", [][2]string{
		{"META-INF/container.xml", "<container><rootfiles><rootfile full-path='OPS/book.opf'/></rootfiles></container>"},
		{"OPS/book.opf", "<package><metadata xmlns:dc='urn:dc'><dc:title>一本书</dc:title><dc:creator>作者</dc:creator></metadata><manifest><item id='cover' href='a.png' properties='cover-image'/><item id='one' href='ch/one.xhtml'/></manifest><spine><itemref idref='one'/></spine></package>"},
		{"OPS/a.png", pic.String()},
		{"OPS/ch/one.xhtml", "<h2>正文</h2><script>no()</script><iframe>no</iframe><img src='https://outside.test/a.png'/><img src='../a.png' onload='no()'/><a href='https://outside.test/'>text</a>"},
	})
	if epub.Total != 1 || epub.Title != "一本书" || epub.Author != "作者" || epub.Cover != 2 || get(epub, "pic/2").Code != 200 || get(epub, "pic/3").Code != 422 {
		t.Fatal(epub)
	}
	var page struct{ HTML string }
	if json.Unmarshal(get(epub, "page/1").Body.Bytes(), &page) != nil || !strings.Contains(page.HTML, "<h2>正文</h2>") || !strings.Contains(page.HTML, "/pic/2") || strings.Contains(page.HTML, "outside") || strings.Contains(page.HTML, "no") || strings.Contains(page.HTML, "script") {
		t.Fatal(page)
	}
}
