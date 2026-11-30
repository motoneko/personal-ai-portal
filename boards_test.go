package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func boardJSON(v any) string { b, _ := json.Marshal(v); return string(b) }
func createBoardFixture(t *testing.T, a *app, c *http.Cookie) (string, string) {
	t.Helper()
	p := request(a, "POST", "/portal-api/boards/projects", `{"title":"项目甲"}`, c, a.origin)
	if p.Code != 201 {
		t.Fatal(p.Code, p.Body.String())
	}
	var project boardProject
	json.Unmarshal(p.Body.Bytes(), &project)
	b := request(a, "POST", "/portal-api/boards/projects/"+project.ID+"/boards", `{"title":"白板甲"}`, c, a.origin)
	if b.Code != 201 {
		t.Fatal(b.Code, b.Body.String())
	}
	var board boardRecord
	json.Unmarshal(b.Body.Bytes(), &board)
	return project.ID, board.ID
}
func shareBoardFixture(t *testing.T, a *app, c *http.Cookie, scope, target, role string) (string, *http.Cookie, boardAccess) {
	t.Helper()
	w := request(a, "POST", "/portal-api/boards/shares", boardJSON(map[string]any{"scope": scope, "target": target, "role": role, "days": 7}), c, a.origin)
	if w.Code != 201 {
		t.Fatal(w.Code, w.Body.String())
	}
	var result struct {
		URL   string     `json:"url"`
		Share boardShare `json:"share"`
	}
	json.Unmarshal(w.Body.Bytes(), &result)
	u, _ := url.Parse(result.URL)
	prefix := u.Path
	joined := request(a, "POST", prefix+"api/session", boardJSON(map[string]string{"token": u.Fragment, "name": "朋友"}), nil, a.origin)
	if joined.Code != 200 {
		t.Fatal(joined.Code, joined.Body.String())
	}
	cookie := joined.Result().Cookies()[0]
	if !cookie.HttpOnly || cookie.Path != prefix || cookie.MaxAge < 604790 {
		t.Fatal("guest cookie scope/lifetime")
	}
	req := httptest.NewRequest("GET", prefix, nil)
	req.AddCookie(cookie)
	v, ok := a.boardGuest(req, result.Share.ID)
	if !ok {
		t.Fatal("missing guest session")
	}
	return prefix, cookie, v
}
func dialBoard(t *testing.T, a *app, server, prefix, id string, c *http.Cookie) *websocket.Conn {
	t.Helper()
	conn, res, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server, "http")+prefix+"boards/"+id+"/socket", http.Header{"Origin": {a.origin}, "Cookie": {c.String()}})
	if e != nil {
		if res != nil {
			t.Fatal(res.StatusCode, e)
		}
		t.Fatal(e)
	}
	return conn
}
func readBoardType(t *testing.T, c *websocket.Conn, kind string) map[string]json.RawMessage {
	t.Helper()
	c.SetReadDeadline(time.Now().Add(3 * time.Second))
	for i := 0; i < 50; i++ {
		var m map[string]json.RawMessage
		if e := c.ReadJSON(&m); e != nil {
			t.Fatal(e)
		}
		var k string
		json.Unmarshal(m["type"], &k)
		if k == kind {
			return m
		}
	}
	t.Fatal("message not received", kind)
	return nil
}
func boardTestElement(id string, version, nonce int, deleted bool) json.RawMessage {
	return json.RawMessage(boardJSON(map[string]any{"id": id, "type": "rectangle", "version": version, "versionNonce": nonce, "index": "a0", "x": 10, "y": 20, "width": 50, "height": 30, "isDeleted": deleted}))
}
func TestBoardCapabilitiesAndTransactionalRevocation(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	project, board := createBoardFixture(t, a, c)
	_, other := createBoardFixture(t, a, c)
	for _, path := range []string{"/portal-api/boards/projects", "/board-assets/board.js"} {
		if w := request(a, "GET", path, "", nil, ""); w.Code != 401 {
			t.Fatal("anonymous access", path, w.Code)
		}
	}
	prefix, g, access := shareBoardFixture(t, a, c, "board", board, "edit")
	for _, path := range []string{prefix + "api/boards/" + other, prefix + "api/projects/" + project + "/boards", "/portal-api/boards/projects", "/board-assets/board.js"} {
		w := request(a, "GET", path, "", g, "")
		if w.Code != 401 && w.Code != 404 {
			t.Fatal("capability escaped", path, w.Code)
		}
	}
	if w := request(a, "POST", prefix+"api/session", `{"token":"`+strings.Repeat("0", 64)+`"}`, nil, a.origin); w.Code != 403 {
		t.Fatal("invalid capability accepted")
	}
	if w := request(a, "POST", prefix+"api/session", `{}`, nil, "https://evil.test"); w.Code != 403 {
		t.Fatal("cross-origin join")
	}
	ro, rc, _ := shareBoardFixture(t, a, c, "project", project, "view")
	if w := request(a, "POST", ro+"api/projects/"+project+"/boards", `{"title":"forbidden"}`, rc, a.origin); w.Code != 403 {
		t.Fatal("readonly created board", w.Code)
	}
	projectPrefix, pc, projectAccess := shareBoardFixture(t, a, c, "project", project, "edit")
	if w := request(a, "POST", projectPrefix+"api/projects/"+project+"/boards", `{"title":"朋友的新白板"}`, pc, a.origin); w.Code != 201 {
		t.Fatal("project editor cannot create", w.Code, w.Body.String())
	}
	if w := request(a, "DELETE", projectPrefix+"api/projects/"+project, "{}", pc, a.origin); w.Code != 403 {
		t.Fatal("guest deleted project")
	}
	room := &boardRoom{id: board, project: project, elements: map[string]boardElement{}, peers: map[*boardPeer]bool{}}
	if _, _, e := a.applyBoardPatch(room, []json.RawMessage{boardTestElement("a", 1, 10, false)}, access); e != nil {
		t.Fatal(e)
	}
	if w := request(a, "DELETE", "/portal-api/boards/shares/"+access.ShareID, "{}", c, a.origin); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if _, _, e := a.applyBoardPatch(room, []json.RawMessage{boardTestElement("a", 2, 10, false)}, access); e == nil {
		t.Fatal("stale websocket capability committed after revocation")
	}
	if w := request(a, "GET", prefix+"api/boards/"+board, "", g, ""); w.Code != 401 {
		t.Fatal("revoked cookie retained access")
	}
	a.db.Exec("UPDATE board_shares SET revoked=1 WHERE id=?", projectAccess.ShareID)
	w := httptest.NewRecorder()
	req := httptest.NewRequest("POST", projectPrefix+"api/projects/"+project+"/boards", strings.NewReader(`{"title":"late"}`))
	a.boardProjects(w, req, []string{"projects", project, "boards"}, projectAccess)
	if w.Code != 403 {
		t.Fatal("revocation raced board creation", w.Code)
	}
	owner := boardAccess{Owner: true, Session: digest(c.Value)}
	a.db.Exec("DELETE FROM sessions WHERE id=?", owner.Session)
	if _, _, e := a.applyBoardPatch(room, []json.RawMessage{boardTestElement("a", 3, 10, false)}, owner); e == nil {
		t.Fatal("logged-out owner wrote")
	}
}
func TestBoardFullDuplexMergePersistenceAndDisconnect(t *testing.T) {
	a := testApp(t)
	server := httptest.NewServer(a)
	defer server.Close()
	a.origin = server.URL
	c := loginCookie(t, a)
	project, board := createBoardFixture(t, a, c)
	prefix, g, access := shareBoardFixture(t, a, c, "board", board, "edit")
	roPrefix, roCookie, _ := shareBoardFixture(t, a, c, "board", board, "view")
	readonly := dialBoard(t, a, server.URL, roPrefix+"api/", board, roCookie)
	defer readonly.Close()
	readBoardType(t, readonly, "snapshot")
	readonly.WriteJSON(map[string]any{"type": "patch", "id": "readonly-write", "elements": []json.RawMessage{boardTestElement("forbidden", 1, 10, false)}})
	readBoardType(t, readonly, "error")
	var count int
	a.db.QueryRow("SELECT COUNT(*) FROM board_elements WHERE board_id=?", board).Scan(&count)
	if count != 0 {
		t.Fatal("readonly socket wrote")
	}
	x := dialBoard(t, a, server.URL, "/portal-api/boards/", board, c)
	defer x.Close()
	y := dialBoard(t, a, server.URL, prefix+"api/", board, g)
	defer y.Close()
	readBoardType(t, x, "snapshot")
	readBoardType(t, y, "snapshot")
	var wg sync.WaitGroup
	for i, conn := range []*websocket.Conn{x, y} {
		wg.Add(1)
		go func(i int, conn *websocket.Conn) {
			defer wg.Done()
			id := []string{"from-owner", "from-guest"}[i]
			if e := conn.WriteJSON(map[string]any{"type": "patch", "id": id, "elements": []json.RawMessage{boardTestElement(id, 1, 10, false)}}); e != nil {
				t.Error(e)
			}
		}(i, conn)
	}
	wg.Wait()
	for _, conn := range []*websocket.Conn{x, y} {
		seen := map[string]bool{}
		acked := false
		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		for len(seen) < 2 || !acked {
			var m struct {
				Type     string
				Elements []boardElement
			}
			if e := conn.ReadJSON(&m); e != nil {
				t.Fatal(e)
			}
			if m.Type == "ack" {
				acked = true
			}
			for _, el := range m.Elements {
				seen[el.ID] = true
			}
		}
	}
	// Stale edits cannot resurrect deletion tombstones; equal versions converge by nonce.
	hubCurrent := a.boardManager()
	hubCurrent.mu.Lock()
	room := hubCurrent.rooms[board]
	hubCurrent.mu.Unlock()
	owner := boardAccess{Owner: true, Session: digest(c.Value)}
	for _, e := range []json.RawMessage{boardTestElement("from-owner", 2, 8, true), boardTestElement("from-owner", 1, 1, false), boardTestElement("from-guest", 2, 5, false), boardTestElement("from-guest", 2, 9, false)} {
		if _, _, err := a.applyBoardPatch(room, []json.RawMessage{e}, owner); err != nil {
			t.Fatal(err)
		}
	}
	var dbFile string
	var seq int
	var name string
	a.db.QueryRow("PRAGMA database_list").Scan(&seq, &name, &dbFile)
	freshDB, e := openDB(dbFile)
	if e != nil {
		t.Fatal(e)
	}
	defer freshDB.Close()
	fresh := &app{db: freshDB}
	hub := fresh.boardManager()
	probe := &boardPeer{id: "probe", board: board, access: owner, out: make(chan []byte, 16), done: make(chan struct{})}
	reloaded, e := hub.join(probe)
	if e != nil {
		t.Fatal(e)
	}
	if reloaded.project != project || len(reloaded.elements) != 2 || reloaded.elements["from-guest"].Nonce != 5 || !bytes.Contains(reloaded.elements["from-owner"].Raw, []byte(`"isDeleted":true`)) {
		t.Fatal("durable convergence lost")
	}
	if w := request(a, "DELETE", "/portal-api/boards/shares/"+access.ShareID, "{}", c, a.origin); w.Code != 200 {
		t.Fatal(w.Code)
	}
	y.SetReadDeadline(time.Now().Add(2 * time.Second))
	for {
		if _, _, e = y.ReadMessage(); e != nil {
			break
		}
	}
	_, res, e := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/portal-api/boards/boards/"+board+"/socket", http.Header{"Origin": {"https://evil.test"}, "Cookie": {c.String()}})
	if e == nil || res.StatusCode != 403 {
		t.Fatal("cross-origin websocket accepted")
	}
}
func TestBoardImageIsolationAndValidation(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	_, board := createBoardFixture(t, a, c)
	file := func(value uint8) string {
		im := image.NewRGBA(image.Rect(0, 0, 1, 1))
		im.Set(0, 0, color.RGBA{R: value, A: 255})
		var buf bytes.Buffer
		png.Encode(&buf, im)
		return boardJSON(map[string]any{"id": "image1", "mimeType": "image/png", "dataURL": "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes()), "created": 1})
	}
	path := "/portal-api/boards/boards/" + board + "/files/image1"
	if w := request(a, "PUT", path, file(1), c, a.origin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := request(a, "PUT", path, file(2), c, a.origin); w.Code != 409 {
		t.Fatal("immutable image overwritten", w.Code)
	}
	ro, rc, _ := shareBoardFixture(t, a, c, "board", board, "view")
	if w := request(a, "PUT", ro+"api/boards/"+board+"/files/image1", file(1), rc, a.origin); w.Code != 403 {
		t.Fatal("readonly image write")
	}
	if w := request(a, "GET", ro+"api/boards/"+board+"/files/image1", "", rc, ""); w.Code != 200 {
		t.Fatal("shared image unavailable")
	}
	for _, raw := range []string{`{"id":"x","type":"iframe","version":1}`, `{"id":"x","type":"freedraw","version":1,"pressures":[2]}`, `{"id":"x","type":"line","version":1,"points":[[1]]}`} {
		if _, e := parseBoardElement(json.RawMessage(raw)); e == nil {
			t.Fatal("invalid graphic accepted")
		}
	}
}

func TestBoardSlowPeerMemoryBudget(t *testing.T) {
	hub := &boardHub{}
	peer := func() *boardPeer { return &boardPeer{hub: hub, out: make(chan []byte, 2), done: make(chan struct{})} }
	p := peer()
	p.send(make([]byte, 1024))
	p.send(make([]byte, 1024))
	p.send(make([]byte, 1024))
	select {
	case <-p.done:
	default:
		t.Fatal("slow peer not disconnected")
	}
	if p.queued.Load() != 0 || hub.queued.Load() != 0 {
		t.Fatal("queued bytes leaked after disconnect")
	}
	p = peer()
	p.send(make([]byte, 7<<20))
	select {
	case <-p.done:
	default:
		t.Fatal("oversized peer queue accepted")
	}
	if hub.queued.Load() != 0 {
		t.Fatal("oversized queue leaked")
	}
}

func TestBoardMessageKeepsTextWithinFrameBudget(t *testing.T) {
	text := strings.Repeat("<>&", 100000)
	raw := json.RawMessage(`{"id":"text","type":"text","version":1,"text":"` + text + `"}`)
	payload := boardMessage(map[string]any{"type": "patch", "elements": []json.RawMessage{raw}})
	if len(payload) > boardMaxFrame {
		t.Fatal("valid text amplified beyond frame budget")
	}
	var decoded struct{ Elements []struct{ Text string } }
	if json.Unmarshal(payload, &decoded) != nil || len(decoded.Elements) != 1 || decoded.Elements[0].Text != text {
		t.Fatal("text changed during transport")
	}
}
