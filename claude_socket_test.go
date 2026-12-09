package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestClaudeLiveSocketIsolationAndLogout(t *testing.T) {
	a := testApp(t)
	cookie := loginCookie(t, a)
	key := strings.Repeat("k", 32)
	received := make(chan string, 4)
	closed := make(chan struct{})
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("browser credentials leaked")
		}
		mac := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(mac, "%s\n%s\nGET\n%s\n%s", r.Header.Get("X-Claude-Time"), r.Header.Get("X-Claude-Nonce"), r.URL.RequestURI(), digest(""))
		if hex.EncodeToString(mac.Sum(nil)) != r.Header.Get("X-Claude-Signature") {
			t.Error("unsigned upgrade")
		}
		up := websocket.Upgrader{}
		c, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		defer c.Close()
		defer close(closed)
		c.WriteMessage(websocket.TextMessage, []byte(`{"type":"output","cursor":1}`))
		for {
			_, data, e := c.ReadMessage()
			if e != nil {
				return
			}
			received <- string(data)
		}
	}))
	defer worker.Close()
	t.Setenv("CLAUDE_RUNTIME_URL", worker.URL)
	t.Setenv("CLAUDE_GATEWAY_KEY", key)
	server := httptest.NewServer(a)
	defer server.Close()
	target := "ws" + strings.TrimPrefix(server.URL, "http") + "/portal-api/claude/terminals/12345678-1234-1234-1234-123456789abc/socket?cursor=-1"
	for _, headers := range []http.Header{{"Origin": {a.origin}}, {"Origin": {"https://evil.test"}, "Cookie": {cookie.String()}}} {
		c, response, e := websocket.DefaultDialer.Dial(target, headers)
		if e == nil {
			c.Close()
			t.Fatal("unauthorized websocket accepted")
		}
		if response != nil {
			response.Body.Close()
		}
	}
	browser, _, e := websocket.DefaultDialer.Dial(target, http.Header{"Origin": {a.origin}, "Cookie": {cookie.String()}})
	if e != nil {
		t.Fatal(e)
	}
	defer browser.Close()
	browser.SetReadDeadline(time.Now().Add(3 * time.Second))
	if _, _, e = browser.ReadMessage(); e != nil {
		t.Fatal(e)
	}
	// Neither input waits for an upstream acknowledgement to send the next.
	for _, msg := range []string{`{"type":"input","data":"a"}`, `{"type":"input","data":"b"}`} {
		if e = browser.WriteMessage(websocket.TextMessage, []byte(msg)); e != nil {
			t.Fatal(e)
		}
	}
	for _, want := range []string{`{"type":"input","data":"a"}`, `{"type":"input","data":"b"}`} {
		select {
		case got := <-received:
			if got != want {
				t.Fatal(got)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("input pipeline blocked")
		}
	}
	request(a, "POST", "/portal-api/logout", "{}", cookie, a.origin)
	browser.SetReadDeadline(time.Now().Add(3 * time.Second))
	_, _, e = browser.ReadMessage()
	if !websocket.IsCloseError(e, 4003) {
		t.Fatalf("logout did not close private socket: %v", e)
	}
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		t.Fatal("private upstream leaked after logout")
	}
}
