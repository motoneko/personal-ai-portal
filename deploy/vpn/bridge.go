// Loopback-only WebSocket transport. The proxy core authenticates the opaque
// stream and routes it. Only authenticated flows in its tracker are reported.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
)

type link struct {
	source, entry, route string
	opened               time.Time
	mu                   sync.Mutex
	sent                 time.Time
	challenge            string
	samples              []int64
}

type quality struct {
	Count int    `json:"count"`
	Miss  int    `json:"miss"`
	RTT   *int64 `json:"rttMs"`
}

const deadline = 4 * time.Second

func (l *link) record(ms int64) {
	if len(l.samples) == 30 {
		l.samples = l.samples[1:]
	}
	l.samples = append(l.samples, ms)
	l.challenge = ""
}
func (l *link) pong(data string, now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if data == "" || data != l.challenge {
		return
	}
	if now.Sub(l.sent) > deadline {
		l.record(-1)
		return
	}
	l.record(now.Sub(l.sent).Milliseconds())
}
func (l *link) ping(now time.Time) string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.challenge != "" {
		l.record(-1)
	}
	var b [16]byte
	rand.Read(b[:])
	l.challenge = hex.EncodeToString(b[:])
	l.sent = now
	return l.challenge
}

func (l *link) snapshot(now time.Time) quality {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.challenge != "" && now.Sub(l.sent) > deadline {
		l.record(-1)
	}
	q := quality{Count: len(l.samples)}
	for _, ms := range l.samples {
		if ms < 0 {
			q.Miss++
		} else {
			q.RTT = &ms
		}
	}
	return q
}

type bridge struct {
	links  sync.Map
	entry  string
	active atomic.Int64
}

func (b *bridge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// The HAProxy backend selects the transport after its existing path ACL.
	// Never use request input as a dial address.
	if r.URL.Path == "/ready" && r.Method == "GET" && !websocket.IsWebSocketUpgrade(r) {
		conn, err := net.DialTimeout("tcp", "127.0.0.1:16109", 500*time.Millisecond)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		conn.Close()
		w.WriteHeader(200)
		return
	}
	tag := r.Header.Get("X-Qz-Protocol")
	port := map[string]int{"ss-ws": 16101, "vless-ws": 16102, "vmess-ws-raw": 16103}[tag]
	route := r.Header.Get("X-Qz-Route")
	ip, err := netip.ParseAddr(r.Header.Get("X-Qz-IP"))
	if port == 0 || err != nil || (route != "direct" && route != "cdn" && route != "backbone") || !websocket.IsWebSocketUpgrade(r) {
		http.NotFound(w, r)
		return
	}
	if b.active.Add(1) > 2048 {
		b.active.Add(-1)
		w.WriteHeader(503)
		return
	}
	defer b.active.Add(-1)
	raw, err := net.DialTimeout("tcp", "127.0.0.1:"+strconv.Itoa(port), 3*time.Second)
	if err != nil {
		w.WriteHeader(502)
		return
	}
	defer raw.Close()
	up := websocket.Upgrader{HandshakeTimeout: 5 * time.Second, ReadBufferSize: 4096, WriteBufferSize: 16384}
	ws, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer ws.Close()
	ws.SetReadLimit(16 << 20)
	host := strings.ToLower(r.Host)
	if h, _, e := net.SplitHostPort(host); e == nil {
		host = h
	}
	if host != b.entry && host != os.Getenv("VPN_BACKBONE") {
		host = ""
	}
	l := &link{source: ip.Unmap().String(), entry: host, route: route, opened: time.Now()}
	key := tag + ":" + strconv.Itoa(raw.LocalAddr().(*net.TCPAddr).Port)
	b.links.Store(key, l)
	defer b.links.CompareAndDelete(key, l)
	ws.SetPongHandler(func(data string) error { l.pong(data, time.Now()); return nil })
	done := make(chan struct{})
	defer close(done)
	var last atomic.Int64
	last.Store(time.Now().Unix())
	go func() {
		defer ws.Close()
		defer raw.Close()
		buffer := make([]byte, 32*1024)
		for {
			n, e := raw.Read(buffer)
			if n > 0 {
				last.Store(time.Now().Unix())
				ws.SetWriteDeadline(time.Now().Add(time.Minute))
				if ws.WriteMessage(websocket.BinaryMessage, buffer[:n]) != nil {
					return
				}
			}
			if e != nil {
				return
			}
		}
	}()
	go func() {
		timer := time.NewTicker(6 * time.Second)
		defer timer.Stop()
		for {
			now := time.Now()
			if now.Unix()-last.Load() >= 3600 {
				ws.Close()
				raw.Close()
				return
			}
			if ws.WriteControl(websocket.PingMessage, []byte(l.ping(now)), now.Add(deadline)) != nil {
				ws.Close()
				raw.Close()
				return
			}
			select {
			case <-timer.C:
			case <-done:
				return
			}
		}
	}()
	buf := make([]byte, 16*1024)
	for {
		kind, msg, e := ws.NextReader()
		if e != nil || kind != websocket.BinaryMessage {
			return
		}
		last.Store(time.Now().Unix())
		raw.SetWriteDeadline(time.Now().Add(time.Minute))
		if _, e = io.CopyBuffer(raw, msg, buf); e != nil {
			return
		}
	}
}
