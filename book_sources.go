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
	queue     []*bookJob
	running   bool
}
type discovery struct {
	Key             string `json:"key"`
	Title           string `json:"title"`
	Author          string `json:"author"`
	Language        string `json:"language"`
	Format          string `json:"format"`
	Link            string `json:"link"`
	Added           bool   `json:"added"`
	Publisher       string `json:"publisher,omitempty"`
	Translator      string `json:"translator,omitempty"`
	Description     string `json:"description,omitempty"`
	Year            int    `json:"year,omitempty"`
	Bytes           int64  `json:"bytes,omitempty"`
	Size            string `json:"size,omitempty"`
	Page            int    `json:"page"`
	ExpiresAt       int64  `json:"expiresAt"`
	Version         string `json:"version"`
	id, hash, owner string
	expires         time.Time
}

func bookNumber(id string) bool {
	n, e := strconv.ParseUint(id, 10, 52)
	return e == nil && n > 0 && id == strconv.FormatUint(n, 10)
}

type catalogPage struct {
	Books []discovery `json:"books"`
	Page  int         `json:"page"`
	More  bool        `json:"more"`
}

// Optional metadata can be a number, string or null, even on the same page.
func catalogText(raw json.RawMessage, limit int) string {
	if len(raw) == 0 {
		return ""
	}
	var value string
	if raw[0] == '"' {
		if json.Unmarshal(raw, &value) != nil {
			return ""
		}
	} else if raw[0] >= '0' && raw[0] <= '9' {
		value = string(raw)
	} else {
		return ""
	}
	return bookText(value, limit)
}

func (s *bookSources) zSearch(ctx context.Context, session zSession, q string, page int) (catalogPage, error) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	res, err := s.zRequest(ctx, session, "/eapi/book/search", url.Values{"message": {q}, "limit": {"25"}, "page": {strconv.Itoa(page)}, "extensions[]": {"epub", "pdf", "txt", "cbz", "md"}})
	if err != nil {
		return catalogPage{}, err
	}
	defer res.Body.Close()
	var result struct {
		zEnvelope
		Pagination struct {
			Total json.RawMessage `json:"total_pages"`
		}
		Books []struct {
			ID                                                                 json.Number
			Hash, Title, Author, Language, Extension                           string
			Year, Filesize, FilesizeString, Publisher, Translator, Description json.RawMessage
		}
	}
	if json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&result) != nil {
		return catalogPage{}, errors.New("invalid catalog response")
	}
	if result.expired() {
		return catalogPage{}, errZExpired
	}
	if result.Books == nil || result.failed() {
		return catalogPage{}, errors.New("invalid response")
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
		year, _ := strconv.Atoi(catalogText(b.Year, 10))
		if year < 1 || year > 9999 {
			year = 0
		}
		size, _ := strconv.ParseInt(catalogText(b.Filesize, 20), 10, 64)
		if size < 0 || size > 1<<50 {
			size = 0
		}
		books = append(books, discovery{
			Page: page, Year: year, Bytes: size, Size: catalogText(b.FilesizeString, 24),
			Publisher: catalogText(b.Publisher, 100), Translator: catalogText(b.Translator, 80), Description: catalogText(b.Description, 700),
			Version: digest(session.owner() + "/" + b.Hash + "/" + ext),
			id:      id, hash: b.Hash, Title: bookText(b.Title, 120), Author: bookText(b.Author, 60), Language: bookText(b.Language, 24), Format: ext, owner: session.owner(), Link: session.Origin + "/book/" + id + "/" + b.Hash})
		if len(books) == 25 {
			break
		}
	}
	total, _ := strconv.Atoi(catalogText(result.Pagination.Total, 10))
	more := page < 100 && len(result.Books) > 0 && (total > page || total <= 0 && len(result.Books) >= 25)
	return catalogPage{books, page, more}, nil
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
	var arg struct {
		Source, Query, Key string
		Page               int
		Refresh            bool
	}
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
		if !ok {
			fail(w, 404, "书目已过期，请重新搜索")
			return
		}
		saved, problem := a.acquireBook(ctx, b)
		respondBook(w, saved, problem)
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
	if arg.Page < 0 || arg.Page > 100 {
		fail(w, 400, "页码无效")
		return
	}
	page := max(arg.Page, 1)
	session, err := a.activeBookSession()
	if err != nil {
		bookAccountError(w, err)
		return
	}
	result, err := s.zSearch(ctx, session, q, page)
	if errors.Is(err, errZExpired) || errors.Is(err, errZUnavailable) {
		session, err = a.renewBookSession(ctx, session, err)
		if err != nil {
			bookAccountError(w, err)
			return
		}
		result, err = s.zSearch(ctx, session, q, page)
	}
	if err != nil {
		fail(w, 502, "暂时无法取得书目，请稍后重试或打开来源站")
		return
	}
	entries := result.Books
	s.mu.Lock()
	if len(s.results) > 400 {
		for k, v := range s.results {
			if time.Now().After(v.expires) {
				delete(s.results, k)
			}
		}
	}
	if s.results == nil || len(s.results) > 1000 {
		s.results = map[string]discovery{}
	}
	for i := range entries {
		b := &entries[i]
		b.Key = digest("books/" + arg.Source + "/" + b.id)
		b.expires = time.Now().Add(20 * time.Minute)
		b.ExpiresAt = b.expires.UnixMilli()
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
	// Older clients still receive the original first-page array.
	if arg.Page == 0 {
		jsonOut(w, 200, entries)
		return
	}
	if page == 1 && !arg.Refresh {
		a.rememberBookSearch(q)
	}
	jsonOut(w, 200, result)
}
