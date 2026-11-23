package main

import (
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"
	"unicode/utf8"
)

const noteLimit = 8 << 20
const vaultScanLimit = 256 << 20

// Bound simultaneous scans independently of AI jobs on the small host.
var notesScanSlot = make(chan struct{}, 1)

type noteSummary struct {
	Path    string `json:"path"`
	Title   string `json:"title"`
	Updated int64  `json:"updated"`
	Excerpt string `json:"excerpt,omitempty"`
}

func visibleNotePath(p string) bool {
	if !fs.ValidPath(p) || strings.Contains(p, "\\") || !strings.EqualFold(path.Ext(p), ".md") {
		return false
	}
	for _, part := range strings.Split(p, "/") {
		if strings.HasPrefix(part, ".") {
			return false
		}
	}
	return true
}

// Refuse symlinks at every component; os.Root also prevents escape if paths change.
func readNote(root *os.Root, p string) ([]byte, fs.FileInfo, error) {
	if !visibleNotePath(p) {
		return nil, nil, fs.ErrNotExist
	}
	parts := strings.Split(p, "/")
	for i := range parts {
		info, err := root.Lstat(strings.Join(parts[:i+1], "/"))
		if err != nil || info.Mode()&os.ModeSymlink != 0 {
			return nil, nil, fs.ErrNotExist
		}
	}
	f, err := root.Open(p)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > noteLimit {
		return nil, nil, fs.ErrInvalid
	}
	b, err := io.ReadAll(io.LimitReader(f, noteLimit+1))
	if len(b) > noteLimit || !utf8.Valid(b) {
		return nil, nil, fs.ErrInvalid
	}
	return b, info, err
}

func (a *app) notes(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		fail(w, 405, "笔记仅支持只读访问")
		return
	}
	dir := os.Getenv("PORTAL_NOTES_DIR")
	if dir == "" {
		jsonOut(w, 200, map[string]any{"state": "unconfigured", "notes": []noteSummary{}})
		return
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		fail(w, 503, "笔记目录暂时不可用，请稍后重试")
		return
	}
	defer root.Close()
	if p := r.URL.Query().Get("path"); p != "" {
		b, info, err := readNote(root, p)
		if err != nil {
			fail(w, 404, "笔记不存在或无法读取")
			return
		}
		jsonOut(w, 200, map[string]any{"path": p, "title": strings.TrimSuffix(path.Base(p), path.Ext(p)), "content": string(b), "updated": info.ModTime().Unix()})
		return
	}
	select {
	case notesScanSlot <- struct{}{}:
		defer func() { <-notesScanSlot }()
	case <-r.Context().Done():
		return
	}
	query := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if len(query) > 512 {
		fail(w, 400, "搜索词过长")
		return
	}
	notes := []noteSummary{}
	scanned, totalBytes, skipped := 0, 0, 0
	truncated := false
	err = fs.WalkDir(root.FS(), ".", func(p string, d fs.DirEntry, walkErr error) error {
		if err := r.Context().Err(); err != nil {
			return err
		}
		scanned++
		if scanned > 10000 || len(notes) >= 2000 || totalBytes >= vaultScanLimit {
			truncated = true
			return fs.SkipAll
		}
		if walkErr != nil {
			skipped++
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if p != "." && strings.HasPrefix(d.Name(), ".") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() || d.Type()&os.ModeSymlink != 0 || !visibleNotePath(p) {
			return nil
		}
		if query == "" {
			info, err := root.Lstat(p)
			if err != nil || !info.Mode().IsRegular() || info.Size() > noteLimit {
				skipped++
				return nil
			}
			notes = append(notes, noteSummary{Path: p, Title: strings.TrimSuffix(d.Name(), path.Ext(p)), Updated: info.ModTime().Unix()})
			return nil
		}
		b, info, err := readNote(root, p)
		if err != nil {
			skipped++
			return nil
		}
		totalBytes += len(b)
		content := string(b)
		at := strings.Index(strings.ToLower(content), query)
		if query != "" && at < 0 && !strings.Contains(strings.ToLower(p), query) {
			return nil
		}
		excerpt := ""
		if query != "" {
			// Rune-based snippets avoid splitting UTF-8 characters; path-only hits show the start.
			runes := []rune(content)
			start := 0
			if at > 0 {
				start = len([]rune(strings.ToLower(content)[:at])) - 30
				if start < 0 {
					start = 0
				}
			}
			end := start + 140
			if end > len(runes) {
				end = len(runes)
			}
			excerpt = strings.Join(strings.Fields(string(runes[start:end])), " ")
		}
		notes = append(notes, noteSummary{p, strings.TrimSuffix(d.Name(), path.Ext(p)), info.ModTime().Unix(), excerpt})
		return nil
	})
	if err != nil && !errors.Is(err, fs.SkipAll) {
		fail(w, 503, "笔记目录读取失败，请稍后重试")
		return
	}
	jsonOut(w, 200, map[string]any{"state": "available", "notes": notes, "truncated": truncated, "skipped": skipped})
}
