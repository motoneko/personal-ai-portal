package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

var claudeSocketPath = regexp.MustCompile(`^/terminals/[a-f0-9-]{36}/socket$`)
var claudeSockets sync.Map

type claudeSocketOwner struct {
	app     *app
	session string
}

func (a *app) closeClaudeSession(session string) {
	claudeSockets.Range(func(key, value any) bool {
		owner := value.(claudeSocketOwner)
		if owner.app == a && owner.session == session {
			c := key.(*websocket.Conn)
			c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4003, "access expired"), time.Now().Add(time.Second))
			c.Close()
		}
		return true
	})
}

func (a *app) claudeSocket(w http.ResponseWriter, r *http.Request, path string) {
	if r.Header.Get("Origin") != a.origin {
		fail(w, 403, "来源校验失败")
		return
	}
	target, err := url.Parse(os.Getenv("CLAUDE_RUNTIME_URL"))
	key := os.Getenv("CLAUDE_GATEWAY_KEY")
	if err != nil || target == nil || target.Scheme != "http" || target.Host == "" || target.User != nil || len(key) < 32 {
		fail(w, 503, "Claude 执行环境尚未配置")
		return
	}
	target.Scheme = "ws"
	target.Path = path
	target.RawPath = ""
	target.RawQuery = r.URL.RawQuery
	target.Fragment = ""
	stamp, nonce := fmt.Sprint(time.Now().UnixMilli()), token()
	mac := hmac.New(sha256.New, []byte(key))
	fmt.Fprintf(mac, "%s\n%s\nGET\n%s\n%s", stamp, nonce, target.RequestURI(), digest(""))
	headers := http.Header{"X-Claude-Time": {stamp}, "X-Claude-Nonce": {nonce}, "X-Claude-Signature": {hex.EncodeToString(mac.Sum(nil))}}
	dialer := websocket.Dialer{HandshakeTimeout: 5 * time.Second, ReadBufferSize: 4096, WriteBufferSize: 4096}
	worker, response, err := dialer.DialContext(r.Context(), target.String(), headers)
	if err != nil {
		if response != nil && response.Body != nil {
			response.Body.Close()
		}
		fail(w, 502, "Claude 实时连接暂不可用")
		return
	}
	defer worker.Close()
	// The session may expire while opening the private upstream connection.
	if !a.authenticated(r) {
		fail(w, 401, "请先登录个人空间")
		return
	}
	upgrader := websocket.Upgrader{HandshakeTimeout: 5 * time.Second, CheckOrigin: func(req *http.Request) bool { return req.Header.Get("Origin") == a.origin }}
	browser, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer browser.Close()
	cookie, _ := r.Cookie("portal_session")
	claudeSockets.Store(browser, claudeSocketOwner{a, digest(cookie.Value)})
	defer claudeSockets.Delete(browser)
	browser.SetReadLimit(65536)
	worker.SetReadLimit(4 << 20)
	for _, c := range []*websocket.Conn{browser, worker} {
		c.SetReadDeadline(time.Now().Add(65 * time.Second))
		c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(65 * time.Second)) })
	}
	done := make(chan struct{}, 2)
	pump := func(from, to *websocket.Conn) {
		defer func() { done <- struct{}{} }()
		for {
			kind, data, e := from.ReadMessage()
			if e != nil {
				return
			}
			if kind != websocket.TextMessage || !a.authenticated(r) {
				return
			}
			to.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if to.WriteMessage(kind, data) != nil {
				return
			}
		}
	}
	go pump(browser, worker)
	go pump(worker, browser)
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	count := 0
	for {
		select {
		case <-done:
			return
		case <-r.Context().Done():
			return
		case <-tick.C:
			if !a.authenticated(r) {
				browser.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4003, "access expired"), time.Now().Add(time.Second))
				return
			}
			count++
			if count%20 == 0 {
				for _, c := range []*websocket.Conn{browser, worker} {
					if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
						return
					}
				}
			}
		}
	}
}

func isClaudeSocket(r *http.Request) bool {
	return r.Method == "GET" && claudeSocketPath.MatchString(strings.TrimPrefix(r.URL.Path, "/portal-api/claude"))
}
