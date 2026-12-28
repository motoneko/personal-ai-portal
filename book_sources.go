package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

type bookSources struct {
	auth      sync.Mutex
	bindAfter time.Time
	adding    sync.Mutex
	mu        sync.Mutex
	results   map[string]discovery
	transport http.RoundTripper
}
type discovery struct {
	Key             string `json:"key"`
	Title           string `json:"title"`
	Author          string `json:"author"`
	Language        string `json:"language"`
	Format          string `json:"format"`
	Link            string `json:"link"`
	Added           bool   `json:"added"`
	id, hash, owner string
	expires         time.Time
}

func bookNumber(id string) bool {
	n, e := strconv.ParseUint(id, 10, 52)
	return e == nil && n > 0 && id == strconv.FormatUint(n, 10)
}

func (s *bookSources) zSearch(ctx context.Context, session zSession, q string) ([]discovery, error) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	res, err := s.zRequest(ctx, session, "/eapi/book/search", url.Values{"message": {q}, "limit": {"25"}, "page": {"1"}, "extensions[]": {"epub", "pdf", "txt", "cbz", "md"}})
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var result struct {
		zEnvelope
		Books []struct {
			ID                                       json.Number
			Hash, Title, Author, Language, Extension string
		}
	}
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&result) != nil {
		return nil, errors.New("invalid catalog response")
	}
	if result.expired() {
		return nil, errZExpired
	}
	if result.Books == nil || result.failed() {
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
		books = append(books, discovery{id: id, hash: b.Hash, Title: bookText(b.Title, 120), Author: bookText(b.Author, 60), Language: bookText(b.Language, 24), Format: ext, owner: session.owner(), Link: session.Origin + "/book/" + id + "/" + b.Hash})
		if len(books) == 25 {
			break
		}
	}
	return books, nil
}
func (s *bookSources) download(ctx context.Context, session zSession, b discovery) (*http.Response, error) {
	if b.hash == "" || b.owner != session.owner() {
		return nil, errors.New("stale book")
	}
	origin := session.Origin
	res, err := s.zRequest(ctx, session, "/eapi/book/"+b.id+"/"+b.hash+"/file", nil)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var data struct {
		zEnvelope
		File struct{ DownloadLink string }
	}
	if json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(&data) != nil {
		return nil, errors.New("invalid download")
	}
	if data.expired() {
		return nil, errZExpired
	}
	if data.failed() || data.File.DownloadLink == "" {
		return nil, errors.New("no download")
	}
	u, err := url.Parse(data.File.DownloadLink)
	if err != nil || u.User != nil || !strings.HasPrefix(u.Path, "/") || u.Host != "" && (u.Scheme != "https" || "https://"+u.Host != origin) {
		return nil, errors.New("external download")
	}
	// A file request can consume quota. Never replay it automatically.
	file, e := s.zRequest(ctx, session, u.RequestURI(), nil)
	if e != nil {
		return nil, errors.New("file unavailable")
	}
	return file, nil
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
		session, err := a.activeBookSession()
		if err != nil {
			bookAccountError(w, err)
			return
		}
		if session.owner() != b.owner {
			fail(w, 409, "书源已切换，请重新搜索")
			return
		}
		res, e := s.download(ctx, session, b)
		if errors.Is(e, errZExpired) || errors.Is(e, errZUnavailable) {
			_, err = a.renewBookSession(ctx, session, e)
			if err != nil {
				bookAccountError(w, err)
				return
			}
			if errors.Is(e, errZUnavailable) {
				fail(w, 409, "已切换书源入口，请重新搜索后确认添加")
				return
			}
			fail(w, 409, "已重新登录，请再次确认添加")
			return
		}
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
	if arg.Source != "zlibrary" {
		fail(w, 400, "书目来源未知")
		return
	}
	session, err := a.activeBookSession()
	if err != nil {
		bookAccountError(w, err)
		return
	}
	entries, err := s.zSearch(ctx, session, q)
	if errors.Is(err, errZExpired) || errors.Is(err, errZUnavailable) {
		session, err = a.renewBookSession(ctx, session, err)
		if err != nil {
			bookAccountError(w, err)
			return
		}
		entries, err = s.zSearch(ctx, session, q)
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
