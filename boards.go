package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const boardSchema = `
CREATE TABLE IF NOT EXISTS board_projects(id TEXT PRIMARY KEY,title TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS boards(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,title TEXT NOT NULL,created INTEGER NOT NULL,updated INTEGER NOT NULL,revision INTEGER NOT NULL DEFAULT 0,deleted INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS boards_project ON boards(project_id,deleted);
CREATE TABLE IF NOT EXISTS board_elements(board_id TEXT NOT NULL,id TEXT NOT NULL,version INTEGER NOT NULL,nonce INTEGER NOT NULL,data BLOB NOT NULL,PRIMARY KEY(board_id,id));
CREATE TABLE IF NOT EXISTS board_files(board_id TEXT NOT NULL,id TEXT NOT NULL,data BLOB NOT NULL,PRIMARY KEY(board_id,id));
CREATE TABLE IF NOT EXISTS board_shares(id TEXT PRIMARY KEY,secret_hash TEXT NOT NULL,scope TEXT NOT NULL,target TEXT NOT NULL,role TEXT NOT NULL,expires INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS board_guests(id TEXT PRIMARY KEY,share_id TEXT NOT NULL,name TEXT NOT NULL,expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS board_guests_share ON board_guests(share_id);
`

var boardIDPattern = regexp.MustCompile(`^[a-f0-9]{32}$`)
var elementIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)

type boardProject struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Created int64  `json:"created"`
	Updated int64  `json:"updated"`
	Count   int    `json:"count"`
}
type boardRecord struct {
	ID        string `json:"id"`
	ProjectID string `json:"projectId"`
	Title     string `json:"title"`
	Created   int64  `json:"created"`
	Updated   int64  `json:"updated"`
	Revision  int64  `json:"revision"`
}
type boardShare struct {
	ID      string `json:"id"`
	Scope   string `json:"scope"`
	Target  string `json:"target"`
	Role    string `json:"role"`
	Expires int64  `json:"expires"`
	Created int64  `json:"created"`
	Revoked bool   `json:"revoked"`
}
type boardAccess struct {
	Owner                                       bool
	ShareID, Scope, Target, Role, Name, Session string
}

func (v boardAccess) editable() bool { return v.Owner || v.Role == "edit" }
func boardTitle(s string) string {
	s = strings.TrimSpace(s)
	if len([]rune(s)) > 100 {
		return ""
	}
	return s
}
func boardName(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "访客"
	}
	r := []rune(s)
	if len(r) > 32 {
		s = string(r[:32])
	}
	return s
}
func newBoardID() string { return token()[:32] }

// Each share has its own cookie path; opening another share never replaces the
// capability in an existing tab. Share secrets stay in the URL fragment and are
// exchanged for HttpOnly sessions, never sent in request URLs or access logs.
func (a *app) boardGuest(r *http.Request, shareID string) (boardAccess, bool) {
	c, e := r.Cookie("board_guest")
	if e != nil {
		return boardAccess{}, false
	}
	v := boardAccess{ShareID: shareID, Session: digest(c.Value)}
	now := time.Now().Unix()
	e = a.db.QueryRow(`SELECT s.scope,s.target,s.role,g.name FROM board_guests g JOIN board_shares s ON s.id=g.share_id WHERE g.id=? AND s.id=? AND g.expires>? AND s.revoked=0 AND (s.expires=0 OR s.expires>?)`, v.Session, shareID, now, now).Scan(&v.Scope, &v.Target, &v.Role, &v.Name)
	if e != nil {
		return v, false
	}
	valid := v.Scope == "board" && a.boardAllowed(v, v.Target) || v.Scope == "project" && a.boardProjectAllowed(v, v.Target)
	return v, valid
}
func (a *app) boardAllowed(v boardAccess, id string) bool {
	var project string
	e := a.db.QueryRow(`SELECT b.project_id FROM boards b JOIN board_projects p ON p.id=b.project_id WHERE b.id=? AND b.deleted=0 AND p.deleted=0`, id).Scan(&project)
	return e == nil && (v.Owner || (v.Scope == "board" && v.Target == id) || (v.Scope == "project" && v.Target == project))
}
func (a *app) boardProjectAllowed(v boardAccess, id string) bool {
	var n int
	e := a.db.QueryRow("SELECT 1 FROM board_projects WHERE id=? AND deleted=0", id).Scan(&n)
	return e == nil && (v.Owner || (v.Scope == "project" && v.Target == id))
}
func (a *app) boardAssets(w http.ResponseWriter, r *http.Request, name string) {
	if r.Method != "GET" && r.Method != "HEAD" {
		fail(w, 405, "不支持此方法")
		return
	}
	if name == "" || path.Clean(name) != name || strings.Contains(name, "..") || strings.Contains(name, "\\") {
		http.NotFound(w, r)
		return
	}
	b, e := files.ReadFile("web/dist/boards/" + name)
	if e != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime.TypeByExtension(path.Ext(name)))
	if r.Method != "HEAD" {
		w.Write(b)
	}
}
func (a *app) boardHTML(w http.ResponseWriter, r *http.Request, assets, api string, owner bool) {
	b, e := files.ReadFile("web/boards.html")
	if e != nil {
		http.NotFound(w, r)
		return
	}
	b = bytes.ReplaceAll(b, []byte("{{ASSETS}}"), []byte(assets))
	b = bytes.ReplaceAll(b, []byte("{{API}}"), []byte(api))
	b = bytes.ReplaceAll(b, []byte("{{OWNER}}"), []byte(strconv.FormatBool(owner)))
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Referrer-Policy", "no-referrer")
	// Excalidraw's local font/geometry workers use blob URLs. No external asset host.
	csp := w.Header().Get("Content-Security-Policy") + "; worker-src 'self' blob:"
	if owner {
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		csp = strings.ReplaceAll(csp, "frame-ancestors 'none'", "frame-ancestors 'self'")
	}
	w.Header().Set("Content-Security-Policy", csp)
	if r.Method != "HEAD" {
		w.Write(b)
	}
}
func (a *app) whiteboardRoute(w http.ResponseWriter, r *http.Request) bool {
	p := r.URL.Path
	if strings.HasPrefix(p, "/board-assets/") {
		if !a.authenticated(r) {
			fail(w, 401, "请先登录个人空间")
		} else {
			a.boardAssets(w, r, strings.TrimPrefix(p, "/board-assets/"))
		}
		return true
	}
	if !strings.HasPrefix(p, "/whiteboard/") {
		return false
	}
	parts := strings.Split(strings.TrimPrefix(p, "/whiteboard/"), "/")
	if len(parts) < 3 || parts[0] != "s" || !boardIDPattern.MatchString(parts[1]) {
		http.NotFound(w, r)
		return true
	}
	id := parts[1]
	prefix := "/whiteboard/s/" + id + "/"
	tail := strings.Join(parts[2:], "/")
	if path.Clean(p) != strings.TrimSuffix(p, "/") {
		http.NotFound(w, r)
		return true
	}
	if tail == "access.js" && r.Method == "GET" {
		b, _ := files.ReadFile("web/board-access.js")
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Write(b)
		return true
	}
	if tail == "api/session" && r.Method == "POST" {
		a.joinBoardShare(w, r, id, prefix)
		return true
	}
	access, ok := a.boardGuest(r, id)
	if tail == "" && (r.Method == "GET" || r.Method == "HEAD") {
		if ok {
			a.boardHTML(w, r, prefix+"assets/", prefix+"api", false)
		} else {
			b, _ := files.ReadFile("web/board-access.html")
			b = bytes.ReplaceAll(b, []byte("{{PREFIX}}"), []byte(prefix))
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Referrer-Policy", "no-referrer")
			if r.Method != "HEAD" {
				w.Write(b)
			}
		}
		return true
	}
	if !ok {
		fail(w, 401, "分享已失效或尚未加入，请重新打开分享链接。")
		return true
	}
	if strings.HasPrefix(tail, "assets/") {
		a.boardAssets(w, r, strings.TrimPrefix(tail, "assets/"))
		return true
	}
	if strings.HasPrefix(tail, "api/") {
		a.boardAPI(w, r, strings.TrimPrefix(tail, "api/"), access)
		return true
	}
	http.NotFound(w, r)
	return true
}
func (a *app) joinBoardShare(w http.ResponseWriter, r *http.Request, id, prefix string) {
	if r.Header.Get("Origin") != a.origin || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
		fail(w, 403, "来源校验失败")
		return
	}
	a.mu.Lock()
	key := "board-share:" + a.clientIP(r)
	v := a.attempts[key]
	if time.Now().After(v.until) {
		v = attempt{until: time.Now().Add(time.Minute)}
	}
	v.count++
	if _, exists := a.attempts[key]; !exists && len(a.attempts) >= 4000 {
		for k, t := range a.attempts {
			if time.Now().After(t.until) {
				delete(a.attempts, k)
			}
		}
		if len(a.attempts) >= 4000 {
			a.mu.Unlock()
			fail(w, 429, "尝试过于频繁，请稍后再试。")
			return
		}
	}
	a.attempts[key] = v
	// Keep the limiter bounded even when the public entrypoint receives random IPs.
	if len(a.attempts) > 4000 {
		for k, t := range a.attempts {
			if time.Now().After(t.until) {
				delete(a.attempts, k)
			}
		}
	}
	a.mu.Unlock()
	if v.count > 20 {
		w.Header().Set("Retry-After", "60")
		fail(w, 429, "尝试过于频繁，请稍后再试。")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	var input struct {
		Token string `json:"token"`
		Name  string `json:"name"`
	}
	if json.NewDecoder(r.Body).Decode(&input) != nil || len(input.Token) != 64 {
		fail(w, 403, "分享链接无效或已过期。")
		return
	}
	var expires int64
	var scope, target string
	e := a.db.QueryRow("SELECT expires,scope,target FROM board_shares WHERE id=? AND secret_hash=? AND revoked=0 AND (expires=0 OR expires>?)", id, digest(input.Token), time.Now().Unix()).Scan(&expires, &scope, &target)
	if e != nil {
		fail(w, 403, "分享链接无效或已过期。")
		return
	}
	access := boardAccess{Scope: scope, Target: target}
	valid := false
	if scope == "board" {
		valid = a.boardAllowed(access, target)
	} else {
		valid = a.boardProjectAllowed(access, target)
	}
	if !valid {
		fail(w, 403, "分享链接无效或已过期。")
		return
	}
	session := token()
	until := time.Now().Add(7 * 24 * time.Hour).Unix()
	if expires > 0 && expires < until {
		until = expires
	}
	// A bounded session table prevents repeated joins from growing indefinitely.
	a.db.Exec("DELETE FROM board_guests WHERE expires<?", time.Now().Unix())
	var n int
	a.db.QueryRow("SELECT COUNT(*) FROM board_guests").Scan(&n)
	if n >= 10000 {
		fail(w, 503, "访客席位暂满，请稍后再试。")
		return
	}
	if _, e = a.db.Exec("INSERT INTO board_guests VALUES(?,?,?,?)", digest(session), id, boardName(input.Name), until); e != nil {
		fail(w, 500, "无法加入分享")
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "board_guest", Value: session, Path: prefix, HttpOnly: true, Secure: a.secure, SameSite: http.SameSiteStrictMode, MaxAge: int(until - time.Now().Unix())})
	jsonOut(w, 200, map[string]bool{"ok": true})
}
func (a *app) boardAPI(w http.ResponseWriter, r *http.Request, tail string, access boardAccess) {
	if access.Owner {
		if c, e := r.Cookie("portal_session"); e == nil {
			access.Session = digest(c.Value)
		}
	}

	if r.Method != "GET" && r.Method != "HEAD" {
		if r.Header.Get("Origin") != a.origin || !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			fail(w, 403, "来源校验失败")
			return
		}
	}
	parts := strings.Split(tail, "/")
	if tail == "session" {
		if r.Method == "GET" {
			jsonOut(w, 200, map[string]any{"owner": access.Owner, "role": access.Role, "scope": access.Scope, "target": access.Target, "name": access.Name})
			return
		}
		if r.Method == "PATCH" && !access.Owner {
			var in struct {
				Name string `json:"name"`
			}
			if !decode(w, r, &in) {
				return
			}
			if _, e := a.db.Exec("UPDATE board_guests SET name=? WHERE id=?", boardName(in.Name), access.Session); e != nil {
				fail(w, 500, "无法保存昵称")
				return
			}
			jsonOut(w, 200, map[string]bool{"ok": true})
			return
		}
	}
	if parts[0] == "projects" {
		a.boardProjects(w, r, parts, access)
		return
	}
	if parts[0] == "shares" && access.Owner {
		a.boardShares(w, r, parts)
		return
	}
	if parts[0] != "boards" || len(parts) < 2 || !boardIDPattern.MatchString(parts[1]) || !a.boardAllowed(access, parts[1]) {
		fail(w, 404, "白板不存在或无访问权限")
		return
	}
	id := parts[1]
	if len(parts) == 3 && parts[2] == "socket" && r.Method == "GET" {
		a.boardSocket(w, r, id, access)
		return
	}
	if len(parts) == 4 && parts[2] == "files" {
		a.boardFile(w, r, id, parts[3], access)
		return
	}
	if len(parts) != 2 {
		fail(w, 404, "接口不存在")
		return
	}
	if r.Method == "GET" {
		var b boardRecord
		e := a.db.QueryRow("SELECT id,project_id,title,created,updated,revision FROM boards WHERE id=?", id).Scan(&b.ID, &b.ProjectID, &b.Title, &b.Created, &b.Updated, &b.Revision)
		if e != nil {
			fail(w, 500, "无法读取白板")
			return
		}
		jsonOut(w, 200, b)
		return
	}
	if !access.Owner {
		fail(w, 403, "只有空间主人可以管理白板")
		return
	}
	if r.Method == "PATCH" {
		var in struct {
			Title string `json:"title"`
		}
		if !decode(w, r, &in) {
			return
		}
		in.Title = boardTitle(in.Title)
		if in.Title == "" {
			fail(w, 400, "名称需为 1–100 个字")
			return
		}
		if _, e := a.db.Exec("UPDATE boards SET title=?,updated=? WHERE id=?", in.Title, time.Now().Unix(), id); e != nil {
			fail(w, 500, "重命名失败")
			return
		}
		jsonOut(w, 200, map[string]bool{"ok": true})
		return
	}
	if r.Method == "DELETE" {
		if _, e := a.db.Exec("UPDATE boards SET deleted=1 WHERE id=?", id); e != nil {
			fail(w, 500, "删除失败")
			return
		}
		a.boardManager().disconnect(func(c *boardPeer) bool { return c.board == id })
		jsonOut(w, 200, map[string]bool{"ok": true})
		return
	}
	fail(w, 405, "不支持此方法")
}
func (a *app) boardProjects(w http.ResponseWriter, r *http.Request, parts []string, v boardAccess) {
	if len(parts) == 1 && r.Method == "GET" {
		list := []boardProject{}
		q := `SELECT p.id,p.title,p.created,p.updated,(SELECT COUNT(*) FROM boards b WHERE b.project_id=p.id AND b.deleted=0) FROM board_projects p WHERE p.deleted=0`
		args := []any{}
		if !v.Owner {
			if v.Scope != "project" {
				jsonOut(w, 200, list)
				return
			}
			q += " AND p.id=?"
			args = append(args, v.Target)
		}
		rows, e := a.db.Query(q+" ORDER BY p.updated DESC,p.id LIMIT 100", args...)
		if e != nil {
			fail(w, 500, "无法读取项目")
			return
		}
		defer rows.Close()
		for rows.Next() {
			var p boardProject
			if e = rows.Scan(&p.ID, &p.Title, &p.Created, &p.Updated, &p.Count); e != nil {
				fail(w, 500, "无法读取项目")
				return
			}
			list = append(list, p)
		}
		jsonOut(w, 200, list)
		return
	}
	if len(parts) == 1 && r.Method == "POST" && v.Owner {
		var in struct {
			Title string `json:"title"`
		}
		if !decode(w, r, &in) {
			return
		}
		in.Title = boardTitle(in.Title)
		if in.Title == "" {
			fail(w, 400, "名称需为 1–100 个字")
			return
		}
		now := time.Now().Unix()
		p := boardProject{ID: newBoardID(), Title: in.Title, Created: now, Updated: now}
		res, e := a.db.Exec("INSERT INTO board_projects(id,title,created,updated) SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM board_projects WHERE deleted=0)<100", p.ID, p.Title, now, now)
		if e != nil {
			fail(w, 500, "无法创建项目")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			fail(w, 409, "最多保留 100 个项目")
			return
		}
		jsonOut(w, 201, p)
		return
	}
	if len(parts) < 2 || !boardIDPattern.MatchString(parts[1]) || !a.boardProjectAllowed(v, parts[1]) {
		fail(w, 404, "项目不存在或无访问权限")
		return
	}
	id := parts[1]
	if len(parts) == 3 && parts[2] == "boards" {
		if r.Method == "GET" {
			rows, e := a.db.Query("SELECT id,project_id,title,created,updated,revision FROM boards WHERE project_id=? AND deleted=0 ORDER BY updated DESC,id LIMIT 200", id)
			if e != nil {
				fail(w, 500, "无法读取白板")
				return
			}
			defer rows.Close()
			list := []boardRecord{}
			for rows.Next() {
				var b boardRecord
				if e = rows.Scan(&b.ID, &b.ProjectID, &b.Title, &b.Created, &b.Updated, &b.Revision); e != nil {
					fail(w, 500, "无法读取白板")
					return
				}
				list = append(list, b)
			}
			jsonOut(w, 200, list)
			return
		}
		if r.Method == "POST" && v.editable() {
			var in struct {
				Title string `json:"title"`
			}
			if !decode(w, r, &in) {
				return
			}
			in.Title = boardTitle(in.Title)
			if in.Title == "" {
				fail(w, 400, "名称需为 1–100 个字")
				return
			}
			now := time.Now().Unix()
			b := boardRecord{ID: newBoardID(), ProjectID: id, Title: in.Title, Created: now, Updated: now}
			tx, e := a.db.Begin()
			if e != nil {
				fail(w, 500, "无法创建白板")
				return
			}
			defer tx.Rollback()
			if boardWriteAllowed(tx, v, id, true) != nil {
				fail(w, 403, "项目或访问权限已失效")
				return
			}
			res, e := tx.Exec("INSERT INTO boards(id,project_id,title,created,updated) SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM boards WHERE project_id=? AND deleted=0)<200 AND (SELECT COUNT(*) FROM boards WHERE deleted=0)<1000", b.ID, id, b.Title, now, now, id)
			if e != nil {
				fail(w, 500, "无法创建白板")
				return
			}
			n, _ := res.RowsAffected()
			if n == 0 {
				fail(w, 409, "白板数量已达上限（每项目 200 张，总计 1000 张）")
				return
			}
			if _, e = tx.Exec("UPDATE board_projects SET updated=? WHERE id=?", now, id); e != nil {
				fail(w, 500, "无法创建白板")
				return
			}
			if e = tx.Commit(); e != nil {
				fail(w, 500, "无法创建白板")
				return
			}
			jsonOut(w, 201, b)
			return
		}
	}
	if len(parts) == 2 && v.Owner {
		if r.Method == "PATCH" {
			var in struct {
				Title string `json:"title"`
			}
			if !decode(w, r, &in) {
				return
			}
			in.Title = boardTitle(in.Title)
			if in.Title == "" {
				fail(w, 400, "名称需为 1–100 个字")
				return
			}
			if _, e := a.db.Exec("UPDATE board_projects SET title=?,updated=? WHERE id=?", in.Title, time.Now().Unix(), id); e != nil {
				fail(w, 500, "重命名失败")
				return
			}
			jsonOut(w, 200, map[string]bool{"ok": true})
			return
		}
		if r.Method == "DELETE" {
			if _, e := a.db.Exec("UPDATE board_projects SET deleted=1 WHERE id=?", id); e != nil {
				fail(w, 500, "删除失败")
				return
			}
			a.boardManager().disconnect(func(c *boardPeer) bool { return c.project == id })
			jsonOut(w, 200, map[string]bool{"ok": true})
			return
		}
	}
	fail(w, 403, "无权执行此操作")
}
func (a *app) boardShares(w http.ResponseWriter, r *http.Request, parts []string) {
	if len(parts) == 2 && r.Method == "DELETE" {
		if _, e := a.db.Exec("UPDATE board_shares SET revoked=1 WHERE id=?", parts[1]); e != nil {
			fail(w, 500, "撤销失败")
			return
		}
		a.boardManager().disconnect(func(c *boardPeer) bool { return c.access.ShareID == parts[1] })
		jsonOut(w, 200, map[string]bool{"ok": true})
		return
	}
	if len(parts) != 1 {
		fail(w, 404, "接口不存在")
		return
	}
	if r.Method == "GET" {
		rows, e := a.db.Query("SELECT id,scope,target,role,expires,created,revoked FROM board_shares WHERE scope=? AND target=? ORDER BY created DESC LIMIT 100", r.URL.Query().Get("scope"), r.URL.Query().Get("target"))
		if e != nil {
			fail(w, 500, "无法读取分享")
			return
		}
		defer rows.Close()
		list := []boardShare{}
		for rows.Next() {
			var s boardShare
			if e = rows.Scan(&s.ID, &s.Scope, &s.Target, &s.Role, &s.Expires, &s.Created, &s.Revoked); e != nil {
				fail(w, 500, "无法读取分享")
				return
			}
			list = append(list, s)
		}
		jsonOut(w, 200, list)
		return
	}
	if r.Method == "POST" {
		var in struct {
			Scope  string `json:"scope"`
			Target string `json:"target"`
			Role   string `json:"role"`
			Days   int    `json:"days"`
		}
		if !decode(w, r, &in) {
			return
		}
		owner := boardAccess{Owner: true}
		valid := in.Scope == "board" && a.boardAllowed(owner, in.Target) || in.Scope == "project" && a.boardProjectAllowed(owner, in.Target)
		if !valid || (in.Role != "view" && in.Role != "edit") || (in.Days != 0 && in.Days != 1 && in.Days != 7 && in.Days != 30) {
			fail(w, 400, "分享参数无效")
			return
		}
		s := boardShare{ID: newBoardID(), Scope: in.Scope, Target: in.Target, Role: in.Role, Created: time.Now().Unix()}
		if in.Days > 0 {
			s.Expires = time.Now().Add(time.Duration(in.Days) * 24 * time.Hour).Unix()
		}
		secret := token()
		res, e := a.db.Exec("INSERT INTO board_shares(id,secret_hash,scope,target,role,expires,created) SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM board_shares WHERE revoked=0 AND (expires=0 OR expires>?))<1000", s.ID, digest(secret), s.Scope, s.Target, s.Role, s.Expires, s.Created, time.Now().Unix())
		if e != nil {
			fail(w, 500, "无法创建分享")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			fail(w, 409, "有效分享链接数量已达上限")
			return
		}
		jsonOut(w, 201, map[string]any{"share": s, "url": a.origin + "/whiteboard/s/" + s.ID + "/#" + secret})
		return
	}
	fail(w, 405, "不支持此方法")
}

// Lazy initialization also keeps the ordinary portal tests and old databases
// compatible. This manager contains only connected rooms, not a second database.
func (a *app) boardManager() *boardHub {
	a.boardOnce.Do(func() {
		a.boardHub = &boardHub{app: a, rooms: map[string]*boardRoom{}, fileSlots: make(chan struct{}, 4)}
	})
	return a.boardHub
}

// Validate capabilities inside the write transaction: revocation, expiry and
// deletion cannot race a websocket stroke, image upload or guest board creation.
func boardWriteAllowed(tx *sql.Tx, v boardAccess, id string, project bool) error {
	denied := errors.New("白板或访问权限已失效")
	var parent string
	if project {
		var n int
		if tx.QueryRow("SELECT 1 FROM board_projects WHERE id=? AND deleted=0", id).Scan(&n) != nil {
			return denied
		}
		parent = id
	} else if tx.QueryRow("SELECT b.project_id FROM boards b JOIN board_projects p ON p.id=b.project_id WHERE b.id=? AND b.deleted=0 AND p.deleted=0", id).Scan(&parent) != nil {
		return denied
	}
	now := time.Now().Unix()
	if v.Owner {
		var n int
		if tx.QueryRow("SELECT 1 FROM sessions WHERE id=? AND expires>?", v.Session, now).Scan(&n) != nil {
			return denied
		}
		return nil
	}
	var scope, target, role string
	if tx.QueryRow("SELECT s.scope,s.target,s.role FROM board_guests g JOIN board_shares s ON s.id=g.share_id WHERE g.id=? AND s.id=? AND g.expires>? AND s.revoked=0 AND (s.expires=0 OR s.expires>?)", v.Session, v.ShareID, now, now).Scan(&scope, &target, &role) != nil {
		return denied
	}
	if role != "edit" || !(scope == "project" && target == parent || !project && scope == "board" && target == id) {
		return denied
	}
	return nil
}
