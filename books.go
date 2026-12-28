package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const booksSchema = `
CREATE TABLE IF NOT EXISTS library_searches (id INTEGER PRIMARY KEY, term TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS library_account (id INTEGER PRIMARY KEY CHECK (id = 1), sealed BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS library_books (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL DEFAULT '', shelf TEXT NOT NULL,
 archived INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, opened INTEGER NOT NULL DEFAULT 0,
 page INTEGER NOT NULL DEFAULT 1, fraction REAL NOT NULL DEFAULT 0, total INTEGER NOT NULL DEFAULT 0,
 cover INTEGER NOT NULL DEFAULT -1, spine TEXT NOT NULL DEFAULT '[]'
);
INSERT OR IGNORE INTO library_books(id,kind,title,author,shelf,added) VALUES
 ('ashuai','comic','阿衰','猫小乐','漫画',4);
DELETE FROM library_books WHERE kind='classic' AND id IN ('peach','poems','lotus');
`
const maxBookSize = 80 << 20

type libraryBook struct {
	ID       string  `json:"id"`
	Kind     string  `json:"kind"`
	Title    string  `json:"title"`
	Author   string  `json:"author"`
	Shelf    string  `json:"shelf"`
	Archived bool    `json:"archived"`
	Added    int64   `json:"added"`
	Opened   int64   `json:"opened"`
	Page     int     `json:"page"`
	Fraction float64 `json:"fraction"`
	Total    int     `json:"total"`
	Cover    int     `json:"cover"`
}

func libraryDir() string { return filepath.Join(filepath.Dir(env("PORTAL_DB", "portal.db")), "books") }
func bookText(s string, limit int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > limit {
		s = string([]rune(s)[:limit])
	}
	return s
}
func (a *app) libraryList(w http.ResponseWriter) {
	// Keep the comic reader's existing per-chapter positions as the source
	// of truth, including reads made before the general bookshelf existed.
	rows, err := a.db.Query(`SELECT id,kind,title,author,shelf,archived,added,
		CASE WHEN kind='comic' THEN COALESCE((SELECT max(changed) FROM ashuai_positions WHERE slot=0),0) ELSE opened END,
		page,fraction,total,cover FROM library_books ORDER BY added DESC`)
	if err != nil {
		fail(w, 500, "无法打开书架")
		return
	}
	defer rows.Close()
	books := []libraryBook{}
	for rows.Next() {
		var b libraryBook
		if rows.Scan(&b.ID, &b.Kind, &b.Title, &b.Author, &b.Shelf, &b.Archived, &b.Added, &b.Opened, &b.Page, &b.Fraction, &b.Total, &b.Cover) != nil {
			fail(w, 500, "无法读取藏书")
			return
		}
		books = append(books, b)
	}
	if rows.Err() != nil {
		fail(w, 500, "无法读取藏书")
		return
	}
	jsonOut(w, 200, books)
}

func (a *app) importBook(w http.ResponseWriter, r *http.Request) {
	name, e := url.PathUnescape(r.Header.Get("X-Book-Name"))
	ext := filepath.Ext(name)
	b := libraryBook{ID: token(), Kind: strings.ToLower(strings.TrimPrefix(ext, ".")), Title: bookText(strings.TrimSuffix(filepath.Base(name), ext), 120), Shelf: "未分类", Added: time.Now().UnixMilli(), Page: 1, Cover: -1}
	if e != nil || b.Title == "" || !utf8.ValidString(name) || r.Header.Get("Content-Type") != "application/octet-stream" {
		fail(w, 400, "请提供电子书文件")
		return
	}
	stored, problem := a.saveBook(r.Body, r.ContentLength, b, r.Header.Get("X-Book-Series") == "ashuai")
	respondBook(w, stored, problem)
}

type bookFailure struct {
	status  int
	message string
}

func respondBook(w http.ResponseWriter, b libraryBook, problem *bookFailure) {
	if problem != nil {
		fail(w, problem.status, problem.message)
		return
	}
	jsonOut(w, 201, b)
}

func (a *app) saveBook(body io.Reader, length int64, b libraryBook, comic bool) (libraryBook, *bookFailure) {
	switch b.Kind {
	case "epub", "pdf", "txt", "md", "cbz":
	default:
		return b, &bookFailure{400, "文件格式暂不支持"}
	}
	if length > maxBookSize {
		return b, &bookFailure{413, "文件不能超过 80 MB"}
	}
	if os.MkdirAll(libraryDir(), 0700) != nil {
		return b, &bookFailure{500, "无法创建书架目录"}
	}
	file := filepath.Join(libraryDir(), b.ID)
	out, e := os.OpenFile(file, os.O_EXCL|os.O_CREATE|os.O_WRONLY, 0600)
	if e != nil {
		return b, &bookFailure{500, "无法创建藏书"}
	}
	saved := false
	defer func() {
		if !saved {
			os.Remove(file)
		}
	}()
	size, e := io.Copy(out, io.LimitReader(body, maxBookSize+1))
	if closeErr := out.Close(); closeErr != nil || e != nil || size == 0 || size > maxBookSize {
		return b, &bookFailure{400, "请检查文件是否完整，单本上限 80 MB"}
	}
	var spine []int
	if b.Kind == "epub" || b.Kind == "cbz" {
		spine, e = inspectBookArchive(file, &b)
		if e != nil || len(spine) == 0 {
			return b, &bookFailure{400, "无法识别书籍目录，请使用未加密且内容完整的 EPUB 或 CBZ"}
		}
		b.Total = len(spine)
		if b.Kind == "cbz" {
			b.Shelf = "漫画"
		}
	} else {
		f, err := os.Open(file)
		if err != nil {
			return b, &bookFailure{500, "无法打开文件"}
		}
		data, err := io.ReadAll(io.LimitReader(f, 4096))
		f.Close()
		if err != nil || b.Kind == "pdf" && !strings.HasPrefix(string(data), "%PDF-") || b.Kind != "pdf" && (size > 8<<20 || strings.Contains(string(data), "\x00")) {
			return b, &bookFailure{400, "请检查文件格式，文本书支持 UTF-8 或 GBK，最大 8 MB"}
		}
	}
	if strings.Contains(b.Title, "阿衰") || comic {
		b.Shelf = "阿衰"
	}
	encoded, _ := json.Marshal(spine)
	_, e = a.db.Exec("INSERT INTO library_books(id,kind,title,author,shelf,added,total,cover,spine) VALUES(?,?,?,?,?,?,?,?,?)", b.ID, b.Kind, b.Title, b.Author, b.Shelf, b.Added, b.Total, b.Cover, string(encoded))
	if e != nil {
		return b, &bookFailure{500, "藏书保存失败"}
	}
	saved = true
	return b, nil
}

func (a *app) booksAPI(w http.ResponseWriter, r *http.Request) {
	route := strings.TrimPrefix(r.URL.Path, "/portal-api/books")
	if route == "" && r.Method == http.MethodGet {
		a.libraryList(w)
		return
	}
	if route == "/queue" {
		a.bookQueue(w, r)
		return
	}
	if route == "/history" {
		a.bookHistory(w, r)
		return
	}
	if route == "/account" {
		a.bookAccount(w, r)
		return
	}
	if route == "/import" && r.Method == http.MethodPost {
		a.importBook(w, r)
		return
	}
	if (route == "/search" || route == "/acquire") && r.Method == http.MethodPost {
		a.discoverBooks(w, r, route == "/acquire")
		return
	}
	id, operation, _ := strings.Cut(strings.TrimPrefix(route, "/"), "/")
	var kind, spine string
	if id == "" || a.db.QueryRow("SELECT kind,spine FROM library_books WHERE id=?", id).Scan(&kind, &spine) != nil {
		fail(w, 404, "书架上没有这本书")
		return
	}
	builtin := kind == "comic"
	file := filepath.Join(libraryDir(), id)
	if r.Method == http.MethodGet && !builtin {
		if operation == "file" {
			w.Header().Set("Content-Type", "application/octet-stream")
			w.Header().Set("Content-Disposition", "attachment; filename=book."+kind)
			http.ServeFile(w, r, file)
			return
		}
		part, num, _ := strings.Cut(operation, "/")
		index, err := strconv.Atoi(num)
		if (kind == "epub" || kind == "cbz") && err == nil && index >= 0 && (part == "page" || part == "pic") {
			serveBookPart(w, id, file, kind, spine, part, index)
			return
		}
	}
	if r.Method != http.MethodPost {
		fail(w, 404, "无效操作")
		return
	}
	var input libraryBook
	if !decode(w, r, &input) {
		return
	}
	var err error
	switch operation {
	case "edit":
		title, shelf, author := bookText(input.Title, 120), bookText(input.Shelf, 32), bookText(input.Author, 60)
		if title == "" || shelf == "" {
			fail(w, 400, "请填写书名和分类")
			return
		}
		_, err = a.db.Exec("UPDATE library_books SET title=?,author=?,shelf=?,archived=? WHERE id=?", title, author, shelf, input.Archived, id)
	case "progress":
		if kind == "comic" || input.Fraction < 0 || input.Fraction > 1 || input.Page < 1 || input.Page > input.Total || input.Total > 100000 {
			fail(w, 400, "阅读位置无效")
			return
		}
		_, err = a.db.Exec("UPDATE library_books SET opened=?,page=?,fraction=?,total=? WHERE id=?", time.Now().UnixMilli(), input.Page, input.Fraction, input.Total, id)
	case "remove":
		if builtin || input.ID != id {
			fail(w, 400, "无法删除这本书")
			return
		}
		err = os.Remove(file)
		if err == nil || os.IsNotExist(err) {
			_, err = a.db.Exec("DELETE FROM library_books WHERE id=?", id)
		}
	default:
		fail(w, 404, "无效操作")
		return
	}
	if err != nil {
		fail(w, 500, "书架更新失败")
		return
	}
	jsonOut(w, 200, map[string]bool{"ok": true})
}
