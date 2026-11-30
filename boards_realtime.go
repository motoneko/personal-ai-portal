package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

const boardMaxScene = 4 << 20
const boardMaxFrame = 1 << 20

type boardElement struct {
	ID      string          `json:"id"`
	Type    string          `json:"type"`
	Version int64           `json:"version"`
	Nonce   int64           `json:"versionNonce"`
	Index   string          `json:"index"`
	Raw     json.RawMessage `json:"-"`
}

func parseBoardElement(raw json.RawMessage) (boardElement, error) {
	var e boardElement
	if len(raw) > 512<<10 || json.Unmarshal(raw, &e) != nil || !elementIDPattern.MatchString(e.ID) || e.Version < 1 || e.Version > 1e12 || e.Nonce < 0 || e.Nonce > 1e12 || len(e.Index) > 128 {
		return e, errors.New("图形数据无效或过大")
	}
	switch e.Type {
	case "rectangle", "diamond", "ellipse", "line", "arrow", "freedraw", "text", "image", "frame", "magicframe":
	default:
		return e, errors.New("不支持此图形类型")
	}
	var geometry struct {
		X, Y, Width, Height float64
		Points              [][]float64
		Pressures           []float64
	}
	if json.Unmarshal(raw, &geometry) != nil || len(geometry.Points) > 30000 || len(geometry.Pressures) > 30000 {
		return e, errors.New("图形数据无效或过大")
	}
	for _, n := range []float64{geometry.X, geometry.Y, geometry.Width, geometry.Height} {
		if math.Abs(n) > 1e7 {
			return e, errors.New("画布坐标超出范围")
		}
	}
	for _, p := range geometry.Points {
		if len(p) != 2 || math.Abs(p[0]) > 1e7 || math.Abs(p[1]) > 1e7 {
			return e, errors.New("笔迹坐标无效")
		}
	}
	for _, p := range geometry.Pressures {
		if p < 0 || p > 1 {
			return e, errors.New("笔迹压力无效")
		}
	}
	e.Raw = raw
	return e, nil
}

// Same deterministic per-element version/nonce rule as Excalidraw's MIT-licensed
// reconcileElements. Deletion tombstones are retained, including across restart.
func boardNewer(a, b boardElement) bool {
	return a.Version > b.Version || (a.Version == b.Version && a.Nonce < b.Nonce)
}

type boardHub struct {
	app       *app
	mu        sync.Mutex
	rooms     map[string]*boardRoom
	peers     int
	queued    atomic.Int64
	fileSlots chan struct{}
}
type boardRoom struct {
	mu          sync.Mutex
	id, project string
	revision    int64
	elements    map[string]boardElement
	size        int
	peers       map[*boardPeer]bool
}
type boardPeer struct {
	hub                *boardHub
	queueMu            sync.Mutex
	queued             atomic.Int64
	id, board, project string
	access             boardAccess
	request            *http.Request
	conn               *websocket.Conn
	out                chan []byte
	done               chan struct{}
	once               sync.Once
	name               string
	pointer            json.RawMessage
	button             string
	selection          map[string]bool
}

func (p *boardPeer) unqueue(data []byte) {
	p.queued.Add(-int64(len(data)))
	if p.hub != nil {
		p.hub.queued.Add(-int64(len(data)))
	}
}
func (p *boardPeer) stop() {
	p.once.Do(func() {
		p.queueMu.Lock()
		defer p.queueMu.Unlock()
		close(p.done)
		if p.conn != nil {
			p.conn.Close()
		}
		for {
			select {
			case data := <-p.out:
				p.unqueue(data)
			default:
				return
			}
		}
	})
}
func (p *boardPeer) send(data []byte) {
	p.queueMu.Lock()
	select {
	case <-p.done:
		p.queueMu.Unlock()
		return
	default:
	}
	n := int64(len(data))
	own := p.queued.Add(n)
	total := int64(0)
	if p.hub != nil {
		total = p.hub.queued.Add(n)
	}
	if own > 6<<20 || total > 16<<20 {
		p.unqueue(data)
		p.queueMu.Unlock()
		p.stop()
		return
	}
	select {
	case p.out <- data:
		p.queueMu.Unlock()
	default:
		p.unqueue(data)
		p.queueMu.Unlock()
		p.stop()
	}
}
func boardMessage(v any) []byte {
	// WebSocket JSON is never embedded in HTML. Keep text containing <, > and &
	// from expanding sixfold past the scene/queue budgets during serialization.
	var b bytes.Buffer
	encoder := json.NewEncoder(&b)
	encoder.SetEscapeHTML(false)
	if encoder.Encode(v) != nil {
		return nil
	}
	return b.Bytes()
}
func (h *boardHub) disconnect(match func(*boardPeer) bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, r := range h.rooms {
		r.mu.Lock()
		for p := range r.peers {
			if match(p) {
				p.stop()
			}
		}
		r.mu.Unlock()
	}
}
func (a *app) boardPeerValid(p *boardPeer) bool {
	if p.access.Owner {
		return a.authenticated(p.request) && a.boardAllowed(p.access, p.board)
	}
	v, ok := a.boardGuest(p.request, p.access.ShareID)
	return ok && a.boardAllowed(v, p.board)
}
func (r *boardRoom) broadcast(data []byte, except *boardPeer) {
	for p := range r.peers {
		if p != except {
			p.send(data)
		}
	}
}
func (r *boardRoom) presence() {
	list := []map[string]any{}
	for p := range r.peers {
		list = append(list, map[string]any{"id": p.id, "name": p.name, "pointer": p.pointer, "button": p.button, "selectedElementIds": p.selection, "readOnly": !p.access.editable()})
	}
	r.broadcast(boardMessage(map[string]any{"type": "presence", "peers": list}), nil)
}
func (r *boardRoom) snapshot() []json.RawMessage {
	elements := make([]boardElement, 0, len(r.elements))
	for _, e := range r.elements {
		elements = append(elements, e)
	}
	sort.Slice(elements, func(i, j int) bool {
		if elements[i].Index == elements[j].Index {
			return elements[i].ID < elements[j].ID
		}
		return elements[i].Index < elements[j].Index
	})
	data := make([]json.RawMessage, 0, len(elements))
	for _, e := range elements {
		data = append(data, e.Raw)
	}
	return data
}
func (h *boardHub) join(p *boardPeer) (*boardRoom, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.peers >= 32 {
		return nil, errors.New("在线协作人数已满，请稍后加入")
	}
	r := h.rooms[p.board]
	if r == nil {
		if len(h.rooms) >= 8 {
			return nil, errors.New("同时打开的白板较多，请稍后加入")
		}
		r = &boardRoom{id: p.board, elements: map[string]boardElement{}, peers: map[*boardPeer]bool{}}
		if e := h.app.db.QueryRow("SELECT project_id,revision FROM boards WHERE id=? AND deleted=0", p.board).Scan(&r.project, &r.revision); e != nil {
			return nil, errors.New("白板已不可用")
		}
		rows, e := h.app.db.Query("SELECT data FROM board_elements WHERE board_id=?", p.board)
		if e != nil {
			return nil, e
		}
		for rows.Next() {
			var raw json.RawMessage
			if e = rows.Scan(&raw); e != nil {
				rows.Close()
				return nil, e
			}
			el, err := parseBoardElement(raw)
			if err != nil {
				rows.Close()
				return nil, err
			}
			r.elements[el.ID] = el
			r.size += len(raw)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return nil, e
		}
		h.rooms[p.board] = r
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.peers) >= 16 {
		return nil, errors.New("这张白板的在线人数已满")
	}
	p.project = r.project
	r.peers[p] = true
	h.peers++
	p.send(boardMessage(map[string]any{"type": "snapshot", "clientId": p.id, "elements": r.snapshot(), "revision": r.revision, "readOnly": !p.access.editable()}))
	r.presence()
	return r, nil
}
func (h *boardHub) leave(r *boardRoom, p *boardPeer) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.peers[p] {
		return
	}
	delete(r.peers, p)
	h.peers--
	if len(r.peers) == 0 {
		delete(h.rooms, r.id)
	} else {
		r.presence()
	}
}
func (a *app) boardSocket(w http.ResponseWriter, r *http.Request, id string, access boardAccess) {
	if r.Header.Get("Origin") != a.origin {
		fail(w, 403, "来源校验失败")
		return
	}
	up := websocket.Upgrader{ReadBufferSize: 4096, WriteBufferSize: 4096, CheckOrigin: func(req *http.Request) bool { return req.Header.Get("Origin") == a.origin }, HandshakeTimeout: 5 * time.Second}
	c, e := up.Upgrade(w, r, nil)
	if e != nil {
		return
	}
	p := &boardPeer{id: newBoardID(), board: id, access: access, request: r, conn: c, out: make(chan []byte, 16), done: make(chan struct{}), name: access.Name, button: "up"}
	defer p.stop()
	h := a.boardManager()
	p.hub = h
	room, e := h.join(p)
	if e != nil {
		c.WriteJSON(map[string]any{"type": "error", "error": e.Error(), "fatal": true})
		return
	}
	defer h.leave(room, p)
	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		defer p.stop()
		for {
			select {
			case <-p.done:
				return
			case data := <-p.out:
				c.SetWriteDeadline(time.Now().Add(10 * time.Second))
				err := c.WriteMessage(websocket.TextMessage, data)
				p.unqueue(data)
				if err != nil {
					return
				}
			case <-ticker.C:
				if !a.boardPeerValid(p) {
					c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4003, "access expired"), time.Now().Add(time.Second))
					return
				}
				if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
					return
				}
			}
		}
	}()
	c.SetReadLimit(boardMaxFrame)
	c.SetReadDeadline(time.Now().Add(45 * time.Second))
	c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(45 * time.Second)) })
	var window = time.Now()
	count, byteCount := 0, 0
	for {
		kind, data, err := c.ReadMessage()
		if err != nil {
			return
		}
		if kind != websocket.TextMessage {
			return
		}
		if time.Since(window) > time.Second {
			window = time.Now()
			count = 0
			byteCount = 0
		}
		count++
		byteCount += len(data)
		if count > 90 || byteCount > 8<<20 {
			return
		}
		if !a.boardPeerValid(p) {
			c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4003, "access expired"), time.Now().Add(time.Second))
			return
		}
		var m struct {
			Type      string            `json:"type"`
			ID        string            `json:"id"`
			Elements  []json.RawMessage `json:"elements"`
			Name      string            `json:"name"`
			Pointer   json.RawMessage   `json:"pointer"`
			Button    string            `json:"button"`
			Selection map[string]bool   `json:"selectedElementIds"`
		}
		if json.Unmarshal(data, &m) != nil {
			return
		}
		if m.Type == "presence" {
			if len(m.Pointer) > 512 || len(m.Selection) > 100 {
				return
			}
			var pointer struct {
				X, Y float64
				Tool string
			}
			if len(m.Pointer) > 0 && string(m.Pointer) != "null" {
				if json.Unmarshal(m.Pointer, &pointer) != nil || math.Abs(pointer.X) > 1e7 || math.Abs(pointer.Y) > 1e7 {
					return
				}
				if pointer.Tool != "pointer" && pointer.Tool != "laser" {
					return
				}
			}
			if m.Button != "up" && m.Button != "down" {
				m.Button = "up"
			}
			room.mu.Lock()
			p.name = boardName(m.Name)
			p.pointer = m.Pointer
			p.button = m.Button
			p.selection = m.Selection
			room.presence()
			room.mu.Unlock()
			continue
		}
		if m.Type != "patch" || len(m.ID) > 64 || m.ID == "" || len(m.Elements) > 200 {
			return
		}
		if !access.editable() {
			p.send(boardMessage(map[string]any{"type": "error", "id": m.ID, "error": "此链接为只读，不能修改白板。"}))
			continue
		}
		canonical, revision, err := a.applyBoardPatch(room, m.Elements, access)
		if err != nil {
			p.send(boardMessage(map[string]any{"type": "error", "id": m.ID, "error": err.Error()}))
			continue
		}
		p.send(boardMessage(map[string]any{"type": "ack", "id": m.ID, "revision": revision, "elements": canonical}))
	}
}
func (a *app) applyBoardPatch(r *boardRoom, raw []json.RawMessage, access boardAccess) ([]json.RawMessage, int64, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	changes := map[string]boardElement{}
	ids := []string{}
	seen := map[string]bool{}
	size := r.size
	for _, b := range raw {
		el, e := parseBoardElement(b)
		if e != nil {
			return nil, r.revision, e
		}
		if seen[el.ID] {
			return nil, r.revision, errors.New("请求包含重复图形")
		}
		seen[el.ID] = true
		ids = append(ids, el.ID)
		old, ok := r.elements[el.ID]
		if !ok || boardNewer(el, old) {
			changes[el.ID] = el
			size += len(b) - len(old.Raw)
		}
	}
	count := len(r.elements)
	for id := range changes {
		if _, ok := r.elements[id]; !ok {
			count++
		}
	}
	if size > boardMaxScene || count > 10000 {
		return nil, r.revision, errors.New("这张白板已达到容量上限，请导出备份并新建白板。")
	}
	if len(changes) > 0 {
		tx, e := a.db.Begin()
		if e != nil {
			return nil, r.revision, errors.New("保存暂时不可用，请重试")
		}
		defer tx.Rollback()
		// Metadata deletion and an already-open socket can race. Check in the same
		// transaction so no deleted board can accept another committed stroke.
		if e = boardWriteAllowed(tx, access, r.id, false); e != nil {
			return nil, r.revision, errors.New("白板已不可用")
		}
		for _, el := range changes {
			if _, e = tx.Exec("INSERT INTO board_elements VALUES(?,?,?,?,?) ON CONFLICT(board_id,id) DO UPDATE SET version=excluded.version,nonce=excluded.nonce,data=excluded.data", r.id, el.ID, el.Version, el.Nonce, []byte(el.Raw)); e != nil {
				return nil, r.revision, errors.New("保存失败，请重试")
			}
		}
		now := time.Now().Unix()
		if _, e = tx.Exec("UPDATE boards SET revision=revision+1,updated=? WHERE id=?", now, r.id); e != nil {
			return nil, r.revision, errors.New("保存失败，请重试")
		}
		if _, e = tx.Exec("UPDATE board_projects SET updated=? WHERE id=?", now, r.project); e != nil {
			return nil, r.revision, errors.New("保存失败，请重试")
		}
		if e = tx.Commit(); e != nil {
			return nil, r.revision, errors.New("保存失败，请重试")
		}
		delta := []json.RawMessage{}
		for id, el := range changes {
			r.elements[id] = el
			delta = append(delta, el.Raw)
		}
		r.size = size
		r.revision++
		// Only durable changes are broadcast/acknowledged. A relay restart cannot lose
		// a stroke already labelled saved in a browser.
		r.broadcast(boardMessage(map[string]any{"type": "patch", "elements": delta, "revision": r.revision}), nil)
	}
	canonical := make([]json.RawMessage, 0, len(ids))
	for _, id := range ids {
		canonical = append(canonical, r.elements[id].Raw)
	}
	return canonical, r.revision, nil
}
func (a *app) boardFile(w http.ResponseWriter, r *http.Request, board, id string, v boardAccess) {
	slots := a.boardManager().fileSlots
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	default:
		fail(w, 503, "图片服务繁忙，请稍后重试")
		return
	}

	if !elementIDPattern.MatchString(id) {
		fail(w, 404, "图片不存在")
		return
	}
	if r.Method == "GET" {
		var data []byte
		if a.db.QueryRow("SELECT data FROM board_files WHERE board_id=? AND id=?", board, id).Scan(&data) != nil {
			fail(w, 404, "图片不存在")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(data)
		return
	}
	if r.Method != "PUT" || !v.editable() {
		fail(w, 403, "无权上传图片")
		return
	}
	var file struct {
		ID            string `json:"id"`
		Mime          string `json:"mimeType"`
		Data          string `json:"dataURL"`
		Created       int64  `json:"created"`
		LastRetrieved int64  `json:"lastRetrieved"`
	}
	if !decode(w, r, &file) {
		return
	}
	if file.ID != id || len(file.Data) > 1800000 {
		fail(w, 400, "图片过大，请压缩到 1.3 MB 以内")
		return
	}
	prefix := "data:" + file.Mime + ";base64,"
	if !strings.HasPrefix(file.Data, prefix) {
		fail(w, 400, "图片格式无效")
		return
	}
	data, e := base64.StdEncoding.DecodeString(strings.TrimPrefix(file.Data, prefix))
	if e != nil {
		fail(w, 400, "图片格式无效")
		return
	}
	cfg, format, e := image.DecodeConfig(bytes.NewReader(data))
	if e != nil || ("image/"+format != file.Mime && !(format == "jpeg" && file.Mime == "image/jpeg")) || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 16000000 {
		fail(w, 400, "请使用尺寸适中的 PNG、JPEG 或 GIF 图片")
		return
	}
	raw, _ := json.Marshal(file)
	tx, e := a.db.Begin()
	if e != nil {
		fail(w, 500, "图片保存失败")
		return
	}
	defer tx.Rollback()
	if boardWriteAllowed(tx, v, board, false) != nil {
		fail(w, 403, "白板或访问权限已失效")
		return
	}
	var total, existing int
	if e = tx.QueryRow("SELECT COALESCE(SUM(length(data)),0) FROM board_files WHERE board_id=?", board).Scan(&total); e != nil {
		fail(w, 500, "图片保存失败")
		return
	}
	tx.QueryRow("SELECT length(data) FROM board_files WHERE board_id=? AND id=?", board, id).Scan(&existing)
	if total-existing+len(raw) > 16<<20 {
		fail(w, 409, "这张白板的图片已达 16 MB，请新建白板")
		return
	}
	// File IDs are content-addressed by the editor. Reusing an existing ID with
	// different data would silently change another participant's image.
	var previous []byte
	e = tx.QueryRow("SELECT data FROM board_files WHERE board_id=? AND id=?", board, id).Scan(&previous)
	if e != nil && !errors.Is(e, sql.ErrNoRows) {
		fail(w, 500, "图片保存失败")
		return
	}
	if e == nil {
		var old struct {
			Data string `json:"dataURL"`
		}
		json.Unmarshal(previous, &old)
		if old.Data != file.Data {
			fail(w, 409, "图片标识冲突，请重新插入图片")
			return
		}
	}
	if _, e = tx.Exec("INSERT OR IGNORE INTO board_files VALUES(?,?,?)", board, id, raw); e != nil {
		fail(w, 500, "图片保存失败")
		return
	}
	if e = tx.Commit(); e != nil {
		fail(w, 500, "图片保存失败")
		return
	}
	jsonOut(w, 200, map[string]bool{"ok": true})
}
