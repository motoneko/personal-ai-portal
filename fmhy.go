package main

import (
	"bufio"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const fmhySchema = `CREATE TABLE IF NOT EXISTS fmhy_cache (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS fmhy_favorites (id TEXT PRIMARY KEY, created INTEGER NOT NULL);`

type fmhyCategory struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Count int    `json:"count"`
}

var fmhyCategories = []fmhyCategory{
	{ID: "ai", Name: "AI 与智能工具"}, {ID: "educational", Name: "学习与教育"}, {ID: "developer-tools", Name: "开发工具"}, {ID: "internet-tools", Name: "网络工具"}, {ID: "privacy", Name: "隐私与安全"}, {ID: "reading", Name: "阅读"}, {ID: "audio", Name: "音乐与音频"}, {ID: "video", Name: "影视与视频"}, {ID: "gaming", Name: "游戏"}, {ID: "gaming-tools", Name: "游戏工具"}, {ID: "image-tools", Name: "图像工具"}, {ID: "video-tools", Name: "视频工具"}, {ID: "text-tools", Name: "文本工具"}, {ID: "file-tools", Name: "文件工具"}, {ID: "system-tools", Name: "系统工具"}, {ID: "social-media-tools", Name: "社交媒体工具"}, {ID: "mobile", Name: "移动设备"}, {ID: "linux-macos", Name: "Linux / macOS"}, {ID: "storage", Name: "存储"}, {ID: "downloading", Name: "下载"}, {ID: "torrenting", Name: "种子工具"}, {ID: "non-english", Name: "多语言资源"}, {ID: "misc", Name: "更多资源"},
}

type fmhyLink struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}
type fmhyEntry struct {
	ID          string     `json:"id"`
	Category    string     `json:"category"`
	Section     string     `json:"section"`
	Title       string     `json:"title"`
	URL         string     `json:"url"`
	Description string     `json:"description"`
	Links       []fmhyLink `json:"links"`
	Starred     bool       `json:"starred"`
	Favorite    bool       `json:"favorite"`
}
type fmhySnapshot struct {
	Commit     string         `json:"commit"`
	Updated    time.Time      `json:"updated"`
	Categories []fmhyCategory `json:"categories"`
	Entries    []fmhyEntry    `json:"entries"`
}
type fmhyLibrary struct {
	mu         sync.RWMutex
	snapshot   *fmhySnapshot
	refreshing bool
	attempted  time.Time
	error      string
	client     *http.Client
}

var fmhyCommit = regexp.MustCompile(`^[a-f0-9]{40}$`)
var fmhyHTML = regexp.MustCompile(`<[^>]*>`)

func fmhyText(s string) string {
	s = fmhyHTML.ReplaceAllString(s, "")
	s = strings.NewReplacer("**", "", "__", "", "`", "", "\u2060", "", "\\[", "[", "\\]", "]", "\\(", "(", "\\)", ")").Replace(s)
	return strings.TrimSpace(s)
}
func fmhyURL(raw string) string {
	raw = strings.Trim(strings.ReplaceAll(strings.ReplaceAll(raw, `\(`, "("), `\)`, ")"), "<>")
	u, e := url.Parse(raw)
	if e != nil {
		return ""
	}
	if !u.IsAbs() {
		base, _ := url.Parse("https://fmhy.net/")
		u = base.ResolveReference(u)
	}
	if (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil {
		return ""
	}
	return u.String()
}

// Extract balanced Markdown links, preserving parentheses in URLs and descriptive labels.
func fmhyLinks(line string) (string, []fmhyLink) {
	var out strings.Builder
	links := []fmhyLink{}
	for i := 0; i < len(line); {
		if line[i] != '[' || (i > 0 && (line[i-1] == '\\' || line[i-1] == '!')) {
			out.WriteByte(line[i])
			i++
			continue
		}
		j := i + 1
		depth := 1
		for ; j < len(line); j++ {
			if line[j] == '\\' {
				j++
				continue
			}
			if line[j] == '[' {
				depth++
			}
			if line[j] == ']' {
				depth--
				if depth == 0 {
					break
				}
			}
		}
		if j+1 >= len(line) || line[j+1] != '(' {
			out.WriteByte(line[i])
			i++
			continue
		}
		k := j + 2
		depth = 1
		for ; k < len(line); k++ {
			if line[k] == '\\' {
				k++
				continue
			}
			if line[k] == '(' {
				depth++
			}
			if line[k] == ')' {
				depth--
				if depth == 0 {
					break
				}
			}
		}
		if k >= len(line) {
			out.WriteByte(line[i])
			i++
			continue
		}
		label := fmhyText(line[i+1 : j])
		raw := strings.TrimSpace(line[j+2 : k])
		if n := strings.Index(raw, ` "`); n >= 0 {
			raw = raw[:n]
		}
		if u := fmhyURL(raw); u != "" {
			links = append(links, fmhyLink{label, u})
		}
		out.WriteString(label)
		i = k + 1
	}
	return fmhyText(out.String()), links
}
func parseFMHY(category, source string) []fmhyEntry {
	entries := []fmhyEntry{}
	seen := map[string]bool{}
	headings := [6]string{}
	fenced := false
	scanner := bufio.NewScanner(strings.NewReader(source))
	scanner.Buffer(make([]byte, 4096), 256<<10)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if strings.HasPrefix(line, "```") || strings.HasPrefix(line, "~~~") {
			fenced = !fenced
			continue
		}
		if fenced {
			continue
		}
		n := len(line) - len(strings.TrimLeft(line, "#"))
		if n > 0 && n <= 6 && len(line) > n && line[n] == ' ' {
			h, _ := fmhyLinks(line[n+1:])
			headings[n-1] = strings.TrimSpace(strings.TrimLeft(h, "►▷ "))
			for k := n; k < 6; k++ {
				headings[k] = ""
			}
			continue
		}
		if !strings.HasPrefix(line, "* ") && !strings.HasPrefix(line, "- ") {
			continue
		}
		line = strings.TrimSpace(line[2:])
		if strings.HasPrefix(line, "**Note") || strings.HasPrefix(line, "**Warning") {
			continue
		}
		plain, links := fmhyLinks(line)
		if len(links) == 0 || links[0].Name == "" {
			continue
		}
		id := digest(category + "\n" + links[0].URL)
		if seen[id] {
			continue
		}
		seen[id] = true
		section := []string{}
		for _, h := range headings {
			if h != "" {
				section = append(section, h)
			}
		}
		entries = append(entries, fmhyEntry{ID: id, Category: category, Section: strings.Join(section, " / "), Title: links[0].Name, URL: links[0].URL, Description: plain, Links: links[1:], Starred: strings.Contains(line, "⭐")})
	}
	return entries
}
func (a *app) fmhyLibrary() *fmhyLibrary {
	a.fmhyOnce.Do(func() {
		m := &fmhyLibrary{client: &http.Client{Timeout: 25 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
		var body string
		if a.db.QueryRow("SELECT body FROM fmhy_cache WHERE id=1").Scan(&body) == nil {
			var s fmhySnapshot
			if json.Unmarshal([]byte(body), &s) == nil && fmhyCommit.MatchString(s.Commit) {
				m.snapshot = &s
			}
		}
		a.fmhy = m
	})
	return a.fmhy
}
func (m *fmhyLibrary) fetch(ctx context.Context, target string, limit int64) ([]byte, error) {
	req, e := http.NewRequestWithContext(ctx, "GET", target, nil)
	if e != nil {
		return nil, e
	}
	req.Header.Set("User-Agent", "Qizhan-FMHY/1.0 (+https://github.com/motoneko/personal-ai-portal)")
	resp, e := m.client.Do(req)
	if e != nil {
		return nil, e
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("source status %d", resp.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if e != nil {
		return nil, e
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("source too large")
	}
	return b, nil
}
func (m *fmhyLibrary) download(ctx context.Context) (*fmhySnapshot, error) {
	b, e := m.fetch(ctx, "https://api.github.com/repos/fmhy/edit/commits/main", 1<<20)
	if e != nil {
		return nil, e
	}
	var commit struct {
		SHA string `json:"sha"`
	}
	if json.Unmarshal(b, &commit) != nil || !fmhyCommit.MatchString(commit.SHA) {
		return nil, fmt.Errorf("invalid revision")
	}
	s := &fmhySnapshot{Commit: commit.SHA, Updated: time.Now().UTC(), Categories: append([]fmhyCategory{}, fmhyCategories...), Entries: []fmhyEntry{}}
	for i, c := range s.Categories {
		b, e = m.fetch(ctx, "https://raw.githubusercontent.com/fmhy/edit/"+s.Commit+"/docs/"+c.ID+".md", 1<<20)
		if e != nil {
			return nil, e
		}
		entries := parseFMHY(c.ID, string(b))
		if len(entries) == 0 {
			return nil, fmt.Errorf("empty category")
		}
		s.Categories[i].Count = len(entries)
		s.Entries = append(s.Entries, entries...)
		if len(s.Entries) > 40000 {
			return nil, fmt.Errorf("too many entries")
		}
	}
	return s, nil
}
func (a *app) refreshFMHY(force bool) {
	m := a.fmhyLibrary()
	m.mu.Lock()
	if m.refreshing || time.Since(m.attempted) < 5*time.Minute || (!force && m.snapshot != nil && time.Since(m.snapshot.Updated) < 24*time.Hour) {
		m.mu.Unlock()
		return
	}
	m.refreshing = true
	m.attempted = time.Now()
	m.error = ""
	m.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		s, e := m.download(ctx)
		if e == nil {
			var b []byte
			b, e = json.Marshal(s)
			if e == nil {
				_, e = a.db.ExecContext(ctx, "INSERT INTO fmhy_cache(id,body) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", string(b))
			}
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		m.refreshing = false
		if e != nil {
			m.error = "目录更新暂时失败，已保留上次可用数据；请稍后重试。"
		} else {
			m.snapshot = s
		}
	}()
}
func fmhyFavorites(db *sql.DB) (map[string]bool, error) {
	rows, e := db.Query("SELECT id FROM fmhy_favorites")
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	result := map[string]bool{}
	for rows.Next() {
		var id string
		if e = rows.Scan(&id); e != nil {
			return nil, e
		}
		result[id] = true
	}
	return result, rows.Err()
}
func (a *app) fmhyAPI(w http.ResponseWriter, r *http.Request) {
	m := a.fmhyLibrary()
	path := strings.TrimPrefix(r.URL.Path, "/portal-api/fmhy")
	if path == "/refresh" && r.Method == "POST" {
		a.refreshFMHY(true)
		jsonOut(w, 202, map[string]bool{"ok": true})
		return
	}
	if path == "/favorite" && r.Method == "POST" {
		var body struct {
			ID       string `json:"id"`
			Favorite bool   `json:"favorite"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048)).Decode(&body) != nil {
			fail(w, 400, "收藏请求无效")
			return
		}
		m.mu.RLock()
		s := m.snapshot
		m.mu.RUnlock()
		found := false
		if s != nil {
			for _, entry := range s.Entries {
				if entry.ID == body.ID {
					found = true
					break
				}
			}
		}
		if !found {
			fail(w, 404, "资源不存在")
			return
		}
		var e error
		if body.Favorite {
			_, e = a.db.Exec("INSERT OR IGNORE INTO fmhy_favorites VALUES(?,?)", body.ID, time.Now().Unix())
		} else {
			_, e = a.db.Exec("DELETE FROM fmhy_favorites WHERE id=?", body.ID)
		}
		if e != nil {
			fail(w, 500, "收藏保存失败")
			return
		}
		jsonOut(w, 200, map[string]bool{"ok": true})
		return
	}
	if path != "" || r.Method != "GET" {
		fail(w, 404, "接口不存在")
		return
	}
	a.refreshFMHY(false)
	m.mu.RLock()
	s, busy, message, attempted := m.snapshot, m.refreshing, m.error, m.attempted
	m.mu.RUnlock()
	favorites, e := fmhyFavorites(a.db)
	if e != nil {
		fail(w, 500, "收藏读取失败")
		return
	}
	q := r.URL.Query()
	page, _ := strconv.Atoi(q.Get("page"))
	if page < 1 {
		page = 1
	}
	query := strings.Fields(strings.ToLower(q.Get("q")))
	if len(q.Get("q")) > 512 {
		fail(w, 400, "搜索词过长")
		return
	}
	items := []fmhyEntry{}
	categories := []fmhyCategory{}
	total := 0
	sections := []string{}
	seenSections := map[string]bool{}
	commit := ""
	var updated *time.Time
	if s != nil {
		categories = s.Categories
		commit = s.Commit
		updated = &s.Updated
		for _, entry := range s.Entries {
			if c := q.Get("category"); c != "" && entry.Category != c {
				continue
			}
			if q.Get("category") != "" && !seenSections[entry.Section] {
				sections = append(sections, entry.Section)
				seenSections[entry.Section] = true
			}
			if section := q.Get("section"); section != "" && entry.Section != section {
				continue
			}
			if q.Get("starred") == "1" && !entry.Starred {
				continue
			}
			entry.Favorite = favorites[entry.ID]
			if q.Get("favorites") == "1" && !entry.Favorite {
				continue
			}
			text := strings.ToLower(entry.Title + " " + entry.Description + " " + entry.Section + " " + entry.URL)
			match := true
			for _, word := range query {
				if !strings.Contains(text, word) {
					match = false
					break
				}
			}
			if !match {
				continue
			}
			total++
			if total > (page-1)*36 && len(items) < 36 {
				items = append(items, entry)
			}
		}
	}
	jsonOut(w, 200, map[string]any{"items": items, "total": total, "page": page, "pageSize": 36, "categories": categories, "sections": sections, "commit": commit, "updated": updated, "refreshing": busy, "retryAfter": max(0, int(time.Until(attempted.Add(5*time.Minute)).Seconds())), "error": message, "favoriteCount": len(favorites), "source": "https://github.com/fmhy/FMHY", "dataSource": "https://github.com/fmhy/edit"})
}
