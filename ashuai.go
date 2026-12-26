package main

import (
	"context"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/html"
)

// The owner has one shared bookshelf. Slot 0 is a reading position and
// positive slots are independent page bookmarks. No artwork goes into SQLite.
const ashuaiSchema = `
CREATE TABLE IF NOT EXISTS ashuai_positions (
 edition TEXT NOT NULL, chapter TEXT NOT NULL, slot INTEGER NOT NULL,
 page INTEGER NOT NULL, total INTEGER NOT NULL, fraction REAL NOT NULL, changed INTEGER NOT NULL,
 PRIMARY KEY(edition,chapter,slot)
);`

const ashuaiOrigin = "https://www.guazimanhua.com"

var ashuaiBooks = map[string]string{"volumes": "10755", "issues": "15351"}
var ashuaiLink = regexp.MustCompile(`^/chapter\.php\?id=([0-9]{1,12})$`)
var ashuaiName = regexp.MustCompile(`^(我的漫画故事|第[0-9]{1,4}([期话]|卷\([一二三四五六七八九十]+\)))$`)
var ashuaiImage = regexp.MustCompile(`^https://img\.guazicdn\.com/th/comics/chapters/[0-9]+/[0-9]+/[0-9]+_[0-9]+\.(webp|jpe?g|png)$`)

type comicChapter struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}
type comicPosition struct {
	Book     string  `json:"book"`
	ID       string  `json:"id"`
	Page     int     `json:"page"`
	Total    int     `json:"total"`
	Fraction float64 `json:"fraction"`
	Bookmark bool    `json:"bookmark"`
	Remove   bool    `json:"remove,omitempty"`
	Changed  int64   `json:"changed"`
}
type comicCatalog struct {
	mu       sync.Mutex
	chapters []comicChapter
	refresh  time.Time
}
type comicManifest struct {
	pages   []string
	refresh time.Time
}
type ashuaiLibrary struct {
	catalogs  sync.Map // edition -> *comicCatalog
	mu        sync.Mutex
	manifests map[string]comicManifest
	transport http.RoundTripper
}

func (lib *ashuaiLibrary) get(ctx context.Context, target string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, err
	}
	client := http.Client{Timeout: 12 * time.Second, Transport: lib.transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return client.Do(req)
}

func (lib *ashuaiLibrary) document(ctx context.Context, path string) (*html.Node, error) {
	res, err := lib.get(ctx, ashuaiOrigin+path)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/html") {
		return nil, errors.New("comic page unavailable")
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, (1<<20)+1))
	if err != nil || len(data) > 1<<20 {
		return nil, errors.New("invalid comic page")
	}
	return html.Parse(strings.NewReader(string(data)))
}

func comicAttr(n *html.Node, key string) string {
	for _, attr := range n.Attr {
		if attr.Key == key {
			return attr.Val
		}
	}
	return ""
}

func comicSection(doc *html.Node, key string) *html.Node {
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		for _, attr := range n.Attr {
			if attr.Key == key {
				return n
			}
		}
	}
	return nil
}

func comicIndex(doc *html.Node) []comicChapter {
	root := comicSection(doc, "data-chapter-list")
	if root == nil {
		return nil
	}
	seen := make(map[string]bool)
	var list []comicChapter
	for n := range root.Descendants() {
		if n.Type != html.ElementNode || n.Data != "a" || n.FirstChild == nil || n.FirstChild.Type != html.TextNode {
			continue
		}
		m := ashuaiLink.FindStringSubmatch(comicAttr(n, "href"))
		title := strings.TrimSpace(n.FirstChild.Data)
		if m == nil || seen[m[1]] || !ashuaiName.MatchString(title) {
			continue
		}
		seen[m[1]] = true
		list = append(list, comicChapter{m[1], title})
	}
	slices.Reverse(list) // The source lists newest first.
	return list
}

func (lib *ashuaiLibrary) catalog(ctx context.Context, book string) []comicChapter {
	entry, _ := lib.catalogs.LoadOrStore(book, &comicCatalog{})
	c := entry.(*comicCatalog)
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Now().Before(c.refresh) {
		return c.chapters
	}
	doc, err := lib.document(ctx, "/comic.php?id="+ashuaiBooks[book])
	if err == nil {
		if list := comicIndex(doc); len(list) > 0 {
			c.chapters = list
			c.refresh = time.Now().Add(6 * time.Hour)
			return list
		}
	}
	if len(c.chapters) > 0 {
		c.refresh = time.Now().Add(time.Minute)
	}
	return c.chapters
}

// Reject malformed lists as a whole to keep page numbers stable.
func comicPages(doc *html.Node, title string) []string {
	root := comicSection(doc, "data-reader-images")
	if root == nil {
		return nil
	}
	var urls []string
	for n := range root.Descendants() {
		if n.Type != html.ElementNode || n.Data != "img" {
			continue
		}
		src := comicAttr(n, "src")
		if len(urls) >= 300 || !ashuaiImage.MatchString(src) || comicAttr(n, "data-page") != strconv.Itoa(len(urls)+1) || !strings.Contains(comicAttr(n, "alt"), title+" ") {
			return nil
		}
		urls = append(urls, src)
	}
	return urls
}

// Only keep chapter metadata. Every page goes through an authenticated,
// numbered route. The browser cannot submit a URL or forward cookies.
func (lib *ashuaiLibrary) manifest(ctx context.Context, c comicChapter) []string {
	lib.mu.Lock()
	m := lib.manifests[c.ID]
	lib.mu.Unlock()
	if time.Now().Before(m.refresh) {
		return m.pages
	}
	doc, err := lib.document(ctx, "/chapter.php?id="+c.ID)
	if err != nil {
		return nil
	}
	pages := comicPages(doc, c.Title)
	if len(pages) == 0 {
		return nil
	}
	lib.mu.Lock()
	defer lib.mu.Unlock()
	if lib.manifests == nil {
		lib.manifests = make(map[string]comicManifest)
	}
	for key, entry := range lib.manifests {
		if time.Now().After(entry.refresh) {
			delete(lib.manifests, key)
		}
	}
	lib.manifests[c.ID] = comicManifest{pages, time.Now().Add(20 * time.Minute)}
	return pages
}

func (lib *ashuaiLibrary) image(w http.ResponseWriter, r *http.Request, src string) {
	res, err := lib.get(r.Context(), src)
	if err == nil {
		defer res.Body.Close()
		const limit = 5 << 20
		if res.StatusCode == http.StatusOK && res.ContentLength <= limit {
			data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
			typ := http.DetectContentType(data)
			if err == nil && len(data) <= limit && (typ == "image/jpeg" || typ == "image/png" || typ == "image/webp") {
				w.Header().Set("Content-Type", typ)
				w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
				w.Write(data)
				return
			}
		}
	}
	fail(w, 502, "暂时无法加载这一页")
}

func (a *app) ashuaiAPI(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/portal-api/ashuai/")
	if path == "state" {
		if r.Method == http.MethodGet {
			a.ashuaiPositions(w)
			return
		}
		if r.Method == http.MethodPost {
			a.ashuaiSave(w, r)
			return
		}
	}
	book, id, chapter := strings.Cut(path, "/")
	if r.Method != http.MethodGet || ashuaiBooks[book] == "" {
		fail(w, 404, "未找到这套漫画")
		return
	}
	list := a.ashuai.catalog(r.Context(), book)
	if len(list) == 0 {
		fail(w, 502, "暂时无法获取漫画目录")
		return
	}
	if !chapter {
		jsonOut(w, 200, list)
		return
	}
	id, number, image := strings.Cut(id, "/")
	index := slices.IndexFunc(list, func(c comicChapter) bool { return c.ID == id })
	if index < 0 {
		fail(w, 404, "目录中没有这一篇")
		return
	}
	pages := a.ashuai.manifest(r.Context(), list[index])
	if len(pages) == 0 {
		fail(w, 502, "暂时无法加载这一篇，请重试或到来源页查看")
		return
	}
	if image {
		n, err := strconv.Atoi(number)
		if err != nil || n < 1 || n > len(pages) || strconv.Itoa(n) != number {
			fail(w, 404, "未找到页码")
			return
		}
		a.ashuai.image(w, r, pages[n-1])
		return
	}
	jsonOut(w, 200, map[string]int{"count": len(pages)})
}

func (a *app) ashuaiPositions(w http.ResponseWriter) {
	rows, err := a.db.Query("SELECT edition,chapter,page,total,fraction,slot>0,changed FROM ashuai_positions ORDER BY changed DESC")
	if err != nil {
		fail(w, 500, "无法获取阅读记录")
		return
	}
	defer rows.Close()
	entries := []comicPosition{}
	for rows.Next() {
		var p comicPosition
		if err := rows.Scan(&p.Book, &p.ID, &p.Page, &p.Total, &p.Fraction, &p.Bookmark, &p.Changed); err != nil {
			fail(w, 500, "无法读取书架")
			return
		}
		entries = append(entries, p)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取书架")
		return
	}
	jsonOut(w, 200, entries)
}

func (a *app) ashuaiSave(w http.ResponseWriter, r *http.Request) {
	var p comicPosition
	if !decode(w, r, &p) {
		return
	}
	if ashuaiBooks[p.Book] == "" || p.Page < 1 || p.Total < p.Page || p.Total > 300 || p.Fraction < 0 || p.Fraction > 1 || p.Remove && !p.Bookmark {
		fail(w, 400, "无效的阅读位置")
		return
	}
	slot := 0
	if p.Bookmark {
		slot = p.Page
	}
	var err error
	if p.Remove {
		_, err = a.db.Exec("DELETE FROM ashuai_positions WHERE edition=? AND chapter=? AND slot=?", p.Book, p.ID, slot)
	} else {
		if !slices.ContainsFunc(a.ashuai.catalog(r.Context(), p.Book), func(c comicChapter) bool { return c.ID == p.ID }) {
			fail(w, 400, "无法确认章节")
			return
		}
		p.Changed = time.Now().UnixMilli()
		_, err = a.db.Exec("INSERT OR REPLACE INTO ashuai_positions(edition,chapter,slot,page,total,fraction,changed) VALUES(?,?,?,?,?,?,?)", p.Book, p.ID, slot, p.Page, p.Total, p.Fraction, p.Changed)
	}
	if err != nil {
		fail(w, 500, "进度保存失败")
		return
	}
	jsonOut(w, 200, p)
}
