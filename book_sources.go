package main

import (
	"bufio"
	"compress/gzip"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const catalogURL = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz"
const ebookMirror = "https://gutenberg.pglaf.org/cache/epub/"

type bookSources struct {
	index     sync.Mutex
	adding    sync.Mutex
	mu        sync.Mutex
	results   map[string]discovery
	transport http.RoundTripper
}
type discovery struct {
	Key      string `json:"key"`
	Title    string `json:"title"`
	Author   string `json:"author"`
	Language string `json:"language"`
	Format   string `json:"format"`
	Link     string `json:"link"`
	Added    bool   `json:"added"`
	id, hash string
	expires  time.Time
}

func (s *bookSources) fetch(req *http.Request) (*http.Response, error) {
	client := http.Client{Transport: s.transport, Timeout: 58 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req.Header.Set("User-Agent", "QizhanBooks/1.0")
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if res.StatusCode != 200 {
		res.Body.Close()
		return nil, errors.New("catalog unavailable")
	}
	return res, nil
}

// Build a bounded, tab-separated search index. Neither personal queries nor
// reading history are sent to the public catalog provider.
func (s *bookSources) updateCatalog(ctx context.Context, file string) error {
	req, _ := http.NewRequestWithContext(ctx, "GET", catalogURL, nil)
	resp, err := s.fetch(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	gz, err := gzip.NewReader(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return err
	}
	defer gz.Close()
	input := io.LimitedReader{R: gz, N: 96 << 20}
	rd := csv.NewReader(&input)
	rd.ReuseRecord = true
	fields, err := rd.Read()
	if err != nil || len(fields) < 6 || fields[1] != "Type" || fields[3] != "Title" {
		return errors.New("unknown catalog")
	}
	dest, err := os.CreateTemp(filepath.Dir(file), "catalog-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(dest.Name())
	defer dest.Close()
	out := bufio.NewWriter(dest)
	count := 0
	for {
		row, err := rd.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
		if row[1] != "Text" || row[3] == "" || !bookNumber(row[0]) {
			continue
		}
		fmt.Fprintf(out, "%s\t%s\t%s\t%s\n", row[0], bookText(row[3], 180), bookText(row[5], 100), bookText(row[4], 24))
		count++
	}
	if count == 0 || input.N <= 0 || out.Flush() != nil || dest.Close() != nil {
		return errors.New("incomplete index")
	}
	return os.Rename(dest.Name(), file)
}
func bookNumber(id string) bool {
	n, e := strconv.ParseUint(id, 10, 52)
	return e == nil && n > 0 && id == strconv.FormatUint(n, 10)
}

var foldedBooks = sync.OnceValue(func() map[rune]rune {
	data, _ := files.ReadFile("web/dist/book-opencc-characters.txt")
	substitutions := make(map[rune]rune)
	for _, row := range strings.Split(string(data), "|") {
		if r := []rune(row); len(r) == 3 && r[1] == ' ' {
			substitutions[r[0]] = r[2]
		}
	}
	return substitutions
})

func foldBook(text string) string {
	table := foldedBooks()
	return strings.Map(func(r rune) rune {
		if r >= 0x3400 {
			if c, ok := table[r]; ok {
				return c
			}
		}
		return r
	}, strings.ToLower(text))
}

func (s *bookSources) publicSearch(ctx context.Context, q string) ([]discovery, error) {
	file := filepath.Join(libraryDir(), ".catalog.tsv")
	if err := os.MkdirAll(libraryDir(), 0700); err != nil {
		return nil, err
	}
	s.index.Lock()
	stat, e := os.Stat(file)
	if e != nil || time.Since(stat.ModTime()) > 7*24*time.Hour {
		if err := s.updateCatalog(ctx, file); err != nil && stat == nil {
			s.index.Unlock()
			return nil, err
		}
	}
	s.index.Unlock()
	f, e := os.Open(file)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	scan := bufio.NewScanner(f)
	exact, other := []discovery{}, []discovery{}
	q = foldBook(q)
	for scan.Scan() {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		row := scan.Text()
		if !strings.Contains(foldBook(row), q) {
			continue
		}
		r := strings.Split(row, "\t")
		if len(r) != 4 || !bookNumber(r[0]) {
			continue
		}
		b := discovery{id: r[0], Title: r[1], Author: r[2], Language: r[3], Format: "epub", Link: "https://www.gutenberg.org/ebooks/" + r[0]}
		if foldBook(r[1]) == q || r[0] == q {
			exact = append(exact, b)
			if len(exact) == 25 {
				break
			}
		} else if len(other) < 25 {
			other = append(other, b)
		}
	}
	return append(exact, other[:min(len(other), 25-len(exact))]...), scan.Err()
}

// Send account credentials only to the operator-selected HTTPS origin. The
// browser cannot select a host, pass credentials or provide a download URL.
func zOrigin() string {
	host := strings.TrimRight(os.Getenv("PORTAL_ZLIBRARY_ORIGIN"), "/")
	u, e := url.Parse(host)
	if e != nil || u.Scheme != "https" || u.User != nil || u.Hostname() == "" || u.Port() != "" || u.String() != "https://"+u.Host || os.Getenv("PORTAL_ZLIBRARY_USER_ID") == "" || os.Getenv("PORTAL_ZLIBRARY_USER_KEY") == "" {
		return ""
	}
	return host
}
func (s *bookSources) zRequest(ctx context.Context, origin, path string, body url.Values) (*http.Response, error) {
	method := "GET"
	var reader io.Reader
	if body != nil {
		method = "POST"
		reader = strings.NewReader(body.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, origin+path, reader)
	if err != nil {
		return nil, err
	}
	if origin == "" || req.URL.Scheme != "https" || "https://"+req.URL.Host != origin || req.URL.User != nil {
		return nil, errors.New("unexpected origin")
	}
	req.Header.Set("Remix-Userid", os.Getenv("PORTAL_ZLIBRARY_USER_ID"))
	req.Header.Set("Remix-Userkey", os.Getenv("PORTAL_ZLIBRARY_USER_KEY"))
	if body != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	return s.fetch(req)
}
func (s *bookSources) zSearch(ctx context.Context, origin, q string) ([]discovery, error) {
	res, err := s.zRequest(ctx, origin, "/eapi/book/search", url.Values{"message": {q}, "limit": {"25"}, "page": {"1"}, "extensions[]": {"epub", "pdf", "txt", "cbz", "md"}})
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var result struct {
		Books []struct {
			ID                                       json.Number
			Hash, Title, Author, Language, Extension string
		}
	}
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&result) != nil || result.Books == nil {
		return nil, errors.New("invalid response")
	}
	books := []discovery{}
	for _, b := range result.Books {
		id := b.ID.String()
		ext := strings.ToLower(b.Extension)
		if !bookNumber(id) || b.Hash == "" || len(b.Hash) > 64 || strings.Trim(b.Hash, "abcdefABCDEF0123456789") != "" || b.Title == "" {
			continue
		}
		switch ext {
		case "epub", "pdf", "txt", "cbz", "md":
		default:
			continue
		}
		books = append(books, discovery{id: id, hash: b.Hash, Title: bookText(b.Title, 120), Author: bookText(b.Author, 60), Language: bookText(b.Language, 24), Format: ext, Link: origin + "/book/" + id + "/" + b.Hash})
		if len(books) == 25 {
			break
		}
	}
	return books, nil
}
func (s *bookSources) download(ctx context.Context, b discovery) (*http.Response, error) {
	if b.hash == "" {
		req, _ := http.NewRequestWithContext(ctx, "GET", ebookMirror+b.id+"/pg"+b.id+"-images-3.epub", nil)
		return s.fetch(req)
	}
	origin := zOrigin()
	res, err := s.zRequest(ctx, origin, "/eapi/book/"+b.id+"/"+b.hash+"/file", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var data struct{ File struct{ DownloadLink string } }
	if json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&data) != nil || data.File.DownloadLink == "" {
		return nil, errors.New("no download")
	}
	u, err := url.Parse(data.File.DownloadLink)
	if err != nil || u.User != nil || !strings.HasPrefix(u.Path, "/") || u.Host != "" && (u.Scheme != "https" || "https://"+u.Host != origin) {
		return nil, errors.New("external download")
	}
	return s.zRequest(ctx, origin, u.RequestURI(), nil)
}

func (a *app) discoverBooks(w http.ResponseWriter, r *http.Request, acquire bool) {
	var arg struct{ Source, Query, Key string }
	if !decode(w, r, &arg) {
		return
	}
	s := &a.sources
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	if acquire {
		s.mu.Lock()
		b, ok := s.results[arg.Key]
		s.mu.Unlock()
		if !ok || time.Now().After(b.expires) {
			fail(w, 404, "书目已过期，请重新搜索")
			return
		}
		if !s.adding.TryLock() {
			fail(w, 409, "已有书籍正在添加，请稍后重试")
			return
		}
		defer s.adding.Unlock()
		var exists bool
		if a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM library_books WHERE id=?)", b.Key).Scan(&exists) != nil || exists {
			fail(w, 409, "此书已在书架或归档中")
			return
		}
		res, e := s.download(ctx, b)
		if e != nil {
			fail(w, 502, "来源没有提供可直接添加的文件，可打开书目后手动导入")
			return
		}
		defer res.Body.Close()
		a.storeBook(w, res.Body, res.ContentLength, libraryBook{ID: b.Key, Title: bookText(b.Title, 120), Author: bookText(b.Author, 60), Kind: b.Format, Shelf: "电子书", Page: 1, Cover: -1, Added: time.Now().UnixMilli()}, false)
		return
	}
	q := bookText(arg.Query, 100)
	if q == "" {
		fail(w, 400, "请输入书名或作者")
		return
	}
	var entries []discovery
	var err error
	switch arg.Source {
	case "gutenberg":
		entries, err = s.publicSearch(ctx, q)
	case "zlibrary":
		origin := zOrigin()
		if origin == "" {
			fail(w, 409, "尚未配置 Z-Library 授权，可在来源站搜索后导入已有文件")
			return
		}
		entries, err = s.zSearch(ctx, origin, q)
	default:
		fail(w, 400, "书目来源未知")
		return
	}
	if err != nil {
		fail(w, 502, "暂时无法取得书目，请稍后重试或打开来源站")
		return
	}
	s.mu.Lock()
	if s.results == nil || len(s.results) > 400 {
		s.results = map[string]discovery{}
	}
	for i := range entries {
		b := &entries[i]
		b.Key = digest("books/" + arg.Source + "/" + b.id)
		b.expires = time.Now().Add(20 * time.Minute)
		s.results[b.Key] = *b
	}
	s.mu.Unlock()
	for i := range entries {
		b := &entries[i]
		if a.db.QueryRow("SELECT EXISTS(SELECT 1 FROM library_books WHERE id=?)", b.Key).Scan(&b.Added) != nil {
			fail(w, 500, "无法读取已有藏书")
			return
		}
	}
	jsonOut(w, 200, entries)
}
