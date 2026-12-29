package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const claudeShareSchema = `
CREATE TABLE IF NOT EXISTS claude_shares (
 id TEXT PRIMARY KEY, session TEXT NOT NULL, title TEXT NOT NULL,
 secret TEXT NOT NULL, password BLOB NOT NULL, control INTEGER NOT NULL,
 created INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claude_guests (
 id TEXT PRIMARY KEY, share TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS claude_guests_share ON claude_guests(share);
`

var (
	shareUUID          = regexp.MustCompile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$")
	guestRoute         = regexp.MustCompile("^/claude/s/([0-9a-f]{32})/(|access.js|terminal.js|terminal.css|api/(?:join|info|leave|start|context|output|socket))$")
	revokeClaudeRoute  = regexp.MustCompile("^/portal-api/claude/shares/([0-9a-f]{32})/revoke$")
	guestCursor        = regexp.MustCompile("^cursor=(-1|[0-9]{1,16})$")
	guestSockets       = make(chan struct{}, 2)
	guestVerifications = make(chan struct{}, 2)
)

type claudeShare struct {
	ID      string `json:"id"`
	Session string `json:"session"`
	Title   string `json:"title"`
	Control bool   `json:"control"`
	Created int64  `json:"created"`
	Expires int64  `json:"expires"`
}
type claudeGuest struct {
	Share, Session, Cookie string
	Control                bool
	Title                  string
	Expires                int64
}

// Read only owner-selected metadata from the authenticated, private runtime.
// Never expose the project list, account information or other active ID to guests.
func claudeMetadata(ctx context.Context, path, query string, dst any) error {
	target, err := url.Parse(os.Getenv("CLAUDE_RUNTIME_URL"))
	key := os.Getenv("CLAUDE_GATEWAY_KEY")
	if err != nil || target.Scheme != "http" || target.Host == "" || target.User != nil || len(key) < 32 {
		return errors.New("runtime not configured")
	}
	target.Path, target.RawPath, target.RawQuery, target.Fragment = path, "", query, ""
	req, err := http.NewRequestWithContext(ctx, "GET", target.String(), nil)
	if err != nil {
		return err
	}
	signClaudeRequest(req, key, nil)
	client := http.Client{Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("metadata unavailable")
	}
	return json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(dst)
}

type claudeActive struct{ Active *struct{ ID, Kind string } }

func (s claudeActive) matches(id string) bool {
	return s.Active != nil && s.Active.Kind == "session" && s.Active.ID == id
}

// An active terminal can be shared even after the owner reloads the page and
// has not yet expanded its project. Login terminals are never eligible.
func shareableClaudeSession(ctx context.Context, id, project string, offset int) (string, error) {
	if project != "" {
		if !shareUUID.MatchString(project) || offset < 0 || offset > 10000 {
			return "", nil
		}
		var rows struct {
			Sessions []struct {
				ID, Name, Project string
				Archived          int
			}
		}
		query := "project=" + project + "&offset=" + strconv.Itoa(offset) + "&archived=0"
		if err := claudeMetadata(ctx, "/sessions", query, &rows); err != nil {
			return "", err
		}
		for _, s := range rows.Sessions {
			if s.ID == id && s.Project == project && s.Archived == 0 {
				return s.Name, nil
			}
		}
	}
	var status claudeActive
	if err := claudeMetadata(ctx, "/status", "", &status); err != nil {
		return "", err
	}
	if status.matches(id) {
		return "Claude 会话 · " + id[:8], nil
	}
	return "", nil
}

func (a *app) claudeShares(w http.ResponseWriter, r *http.Request) {
	now := time.Now().Unix()
	if r.URL.RawPath != "" || r.URL.RawQuery != "" {
		http.NotFound(w, r)
		return
	}
	if parts := revokeClaudeRoute.FindStringSubmatch(r.URL.Path); parts != nil && r.Method == "POST" {
		id := parts[1]
		if _, err := a.db.Exec("DELETE FROM claude_shares WHERE id=?", id); err != nil {
			fail(w, 500, "撤销失败")
			return
		}
		a.closeClaudeSession("share:" + id)
		a.db.Exec("DELETE FROM claude_guests WHERE share=?", id)
		jsonOut(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.URL.Path != "/portal-api/claude/shares" {
		http.NotFound(w, r)
		return
	}
	if r.Method == "GET" {
		rows, err := a.db.Query("SELECT id,session,title,control,created,expires FROM claude_shares WHERE expires>? ORDER BY created DESC,id", now)
		if err != nil {
			fail(w, 500, "无法读取分享")
			return
		}
		defer rows.Close()
		list := []claudeShare{}
		for rows.Next() {
			var s claudeShare
			if rows.Scan(&s.ID, &s.Session, &s.Title, &s.Control, &s.Created, &s.Expires) != nil {
				fail(w, 500, "无法读取分享")
				return
			}
			list = append(list, s)
		}
		if rows.Err() != nil {
			fail(w, 500, "无法读取分享")
			return
		}
		jsonOut(w, 200, map[string]any{"shares": list})
		return
	}
	if r.Method != "POST" {
		fail(w, 405, "不支持的请求")
		return
	}
	var in struct {
		Session, Project, Password string
		Offset, Hours              int
		Control, Confirmed         bool
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || !shareUUID.MatchString(in.Session) ||
		(in.Hours != 1 && in.Hours != 24 && in.Hours != 168 && in.Hours != 720) || utf8.RuneCountInString(strings.TrimSpace(in.Password)) < 8 || len(in.Password) > 256 {
		fail(w, 400, "请选择会话、有效期并设置至少 8 位的独立密码")
		return
	}
	if in.Control && !in.Confirmed {
		fail(w, 400, "请先确认终端操作权限")
		return
	}
	if subtle.ConstantTimeCompare(passwordHash(in.Password, a.salt), a.password) == 1 {
		fail(w, 400, "请使用独立于栖站登录密码的分享密码")
		return
	}
	title, err := shareableClaudeSession(r.Context(), in.Session, in.Project, in.Offset)
	if err != nil {
		fail(w, 503, "无法核对会话，请稍后再试")
		return
	}
	if title == "" {
		fail(w, 409, "请刷新会话列表，选择未归档的 Claude 会话")
		return
	}
	id, secret := token()[:32], token()
	expires := now + int64(in.Hours)*3600
	a.db.Exec("DELETE FROM claude_shares WHERE expires<=?", now)
	a.db.Exec("DELETE FROM claude_guests WHERE expires<=?", now)
	res, err := a.db.Exec(`INSERT INTO claude_shares(id,session,title,secret,password,control,created,expires)
 SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM claude_shares)<40`, id, in.Session, title, digest(secret), passwordHash(in.Password, id), in.Control, now, expires)
	if err != nil {
		fail(w, 500, "无法创建分享")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		fail(w, 409, "有效链接已达 40 条，请先撤销不再使用的链接")
		return
	}
	jsonOut(w, 201, map[string]any{"id": id, "url": a.origin + "/claude/s/" + id + "/#" + secret, "expires": expires})
}

func (a *app) claudeGuest(r *http.Request, id string) (claudeGuest, bool) {
	c, err := r.Cookie("qz_claude_guest")
	if err != nil || len(c.Value) != 64 {
		return claudeGuest{}, false
	}
	g := claudeGuest{Share: id, Cookie: digest(c.Value)}
	now := time.Now().Unix()
	err = a.db.QueryRow(`SELECT s.session,s.control,s.title,s.expires FROM claude_guests g JOIN claude_shares s ON g.share=s.id
 WHERE g.id=? AND s.id=? AND g.expires>? AND s.expires>?`, g.Cookie, id, now, now).Scan(&g.Session, &g.Control, &g.Title, &g.Expires)
	return g, err == nil
}
func (a *app) validClaudeGuest(g claudeGuest) bool {
	var ok int
	now := time.Now().Unix()
	return a.db.QueryRow(`SELECT 1 FROM claude_guests g JOIN claude_shares s ON g.share=s.id
 WHERE g.id=? AND s.id=? AND s.session=? AND s.control=? AND g.expires>? AND s.expires>?`, g.Cookie, g.Share, g.Session, g.Control, now, now).Scan(&ok) == nil
}
func (a *app) guestCookie(w http.ResponseWriter, id, raw string, expires int64) {
	http.SetCookie(w, &http.Cookie{Name: "qz_claude_guest", Path: "/claude/s/" + id + "/", Value: raw, Expires: time.Unix(expires, 0), Secure: a.secure, HttpOnly: true, SameSite: http.SameSiteStrictMode})
}
func (a *app) guestLimit(key string, limit int) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	if len(a.attempts) >= 4000 {
		for k, v := range a.attempts {
			if !now.Before(v.until) {
				delete(a.attempts, k)
			}
		}
		if len(a.attempts) >= 4000 {
			return false
		}
	}
	v := a.attempts[key]
	if !now.Before(v.until) {
		v = attempt{until: now.Add(5 * time.Minute)}
	}
	v.count++
	a.attempts[key] = v
	return v.count <= limit
}
func (a *app) joinClaude(w http.ResponseWriter, r *http.Request, id string) {
	limited := func() { w.Header().Set("Retry-After", "300"); fail(w, 429, "尝试过于频繁，请稍后再试") }
	if !a.guestLimit("claude-ip:"+a.clientIP(r), 30) {
		limited()
		return
	}
	var in struct{ Secret, Password string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || len(in.Secret) != 64 || len(in.Password) > 256 {
		fail(w, 403, "链接无效、已失效或密码不正确")
		return
	}
	var password []byte
	var expires int64
	if a.db.QueryRow("SELECT password,expires FROM claude_shares WHERE id=? AND secret=? AND expires>?", id, digest(in.Secret), time.Now().Unix()).Scan(&password, &expires) != nil {
		fail(w, 403, "链接无效、已失效或密码不正确")
		return
	}
	if !a.guestLimit("claude-pass:"+id, 10) {
		limited()
		return
	}
	select {
	case guestVerifications <- struct{}{}:
		defer func() { <-guestVerifications }()
	default:
		limited()
		return
	}
	if subtle.ConstantTimeCompare(passwordHash(in.Password, id), password) != 1 {
		fail(w, 403, "链接无效、已失效或密码不正确")
		return
	}
	raw := token()
	res, err := a.db.Exec(`INSERT INTO claude_guests(id,share,expires) SELECT ?,id,expires FROM claude_shares WHERE id=? AND expires>?`, digest(raw), id, time.Now().Unix())
	if err != nil {
		fail(w, 500, "暂时无法进入")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		fail(w, 403, "链接已失效")
		return
	}
	a.mu.Lock()
	delete(a.attempts, "claude-pass:"+id)
	a.mu.Unlock()
	a.guestCookie(w, id, raw, expires)
	jsonOut(w, 200, map[string]bool{"ok": true})
}

// Re-encode the two allowed messages, so duplicate or differently-cased JSON
// keys cannot be interpreted differently by the browser gateway and runtime.
func viewerFrame(data []byte) []byte {
	var m struct {
		Type   string `json:"type"`
		Frame  int64  `json:"frame"`
		Cursor int64  `json:"cursor"`
	}
	if json.Unmarshal(data, &m) != nil || (m.Type != "ping" && m.Type != "output-ack") {
		return nil
	}
	result, _ := json.Marshal(m)
	return result
}

// All paths are relative to the invite. Neither an owner cookie nor a client-
// supplied session identifier can expand the set of allowed guest operations.
func (a *app) claudeShareRoute(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/claude/s/") {
		return false
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	m := guestRoute.FindStringSubmatch(r.URL.Path)
	if m == nil || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return true
	}
	id, op := m[1], m[2]
	method := "GET"
	if op == "api/join" || op == "api/leave" || op == "api/start" {
		method = "POST"
	}
	if r.Method != method {
		fail(w, 405, "请求方式无效")
		return true
	}
	origin := r.Header.Get("Origin")
	if origin != "" && origin != a.origin || method == "POST" && (origin != a.origin || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json")) {
		fail(w, 403, "来源校验失败")
		return true
	}
	q := r.URL.RawQuery
	if q != "" && !((op == "api/context" && q == "probe=1") || ((op == "api/socket" || op == "api/output") && guestCursor.MatchString(q))) {
		fail(w, 400, "参数无效")
		return true
	}
	asset := func(name, mime string) {
		b, err := files.ReadFile("web/" + name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", mime+"; charset=utf-8")
		w.Write(b)
	}
	if op == "access.js" {
		asset("claude-share-access.js", "text/javascript")
		return true
	}
	if op == "api/join" {
		a.joinClaude(w, r, id)
		return true
	}
	g, allowed := a.claudeGuest(r, id)
	if op == "" {
		if !allowed {
			asset("claude-share-access.html", "text/html")
		} else {
			asset("claude-guest.html", "text/html")
		}
		return true
	}
	if !allowed {
		fail(w, 401, "请重新打开分享链接")
		return true
	}
	switch op {
	case "terminal.js":
		asset("dist/guest-terminal.js", "text/javascript")
	case "terminal.css":
		asset("dist/guest-terminal.css", "text/css")
	case "api/leave":
		if _, err := a.db.Exec("DELETE FROM claude_guests WHERE id=? AND share=?", g.Cookie, id); err != nil {
			fail(w, 500, "退出失败")
			return true
		}
		a.guestCookie(w, id, "", 1)
		jsonOut(w, 200, map[string]bool{"ok": true})
	case "api/info":
		var s claudeActive
		if claudeMetadata(r.Context(), "/status", "", &s) != nil {
			fail(w, 503, "暂时无法获取终端状态")
			return true
		}
		jsonOut(w, 200, map[string]any{"title": g.Title, "control": g.Control, "expires": g.Expires, "active": s.matches(g.Session), "busy": s.Active != nil && !s.matches(g.Session)})
	case "api/socket":
		a.claudeSocket(w, r, "/terminals/"+g.Session+"/socket", &g)
	case "api/start", "api/output", "api/context":
		req := r.Clone(r.Context())
		req.Body = http.NoBody
		req.ContentLength = 0
		switch op {
		case "api/start":
			if !g.Control {
				fail(w, 403, "仅查看链接无法启动终端")
				return true
			}
			req.URL.Path = "/portal-api/claude/sessions/" + g.Session + "/start"
			req.Body = io.NopCloser(bytes.NewBufferString("{}"))
			req.ContentLength = 2
		case "api/output":
			req.URL.Path = "/portal-api/claude/terminals/" + g.Session + "/output"
		case "api/context":
			req.URL.Path = "/portal-api/claude/sessions/" + g.Session + "/context"
		}
		a.claudeAPI(w, req)
	default:
		http.NotFound(w, r)
	}
	return true
}
