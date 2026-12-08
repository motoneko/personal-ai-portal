package main

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"time"
)

// Rooms use the existing /codex/ control cookie. The browser never reads it;
// the authenticated portal forwards it only to the private workflow service.
func (a *app) roomsProxy(w http.ResponseWriter, r *http.Request) {
	if !a.authenticated(r) {
		fail(w, 401, "请先登录个人空间")
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("Origin") != a.origin || r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin {
		fail(w, 403, "来源校验失败")
		return
	}
	if r.URL.Path == "/rooms" {
		http.Redirect(w, r, "/rooms/", 308)
		return
	}
	key := env("ROOMS_GATEWAY_KEY", "")
	target, e := url.Parse(env("ROOMS_URL", "http://qizhan-dev-rooms:8096"))
	if len(key) < 32 || e != nil || target.Host == "" || target.Scheme != "http" || target.User != nil {
		fail(w, 503, "协作房间尚未配置")
		return
	}
	body, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 262144))
	if e != nil {
		fail(w, 413, "请求过大")
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.Host = target.Host
		for _, k := range []string{"Cookie", "Authorization", "X-Room-Time", "X-Room-Nonce", "X-Room-Session", "X-Room-Signature", "X-Forwarded-User"} {
			pr.Out.Header.Del(k)
		}
		if strings.HasPrefix(r.URL.Path, "/codex/api/rooms/") {
			if c, e := r.Cookie("qizhan_control"); e == nil {
				pr.Out.AddCookie(c)
			}
		}
		c, _ := r.Cookie("portal_session")
		session := digest(c.Value)
		stamp := fmt.Sprint(time.Now().UnixMilli())
		b := make([]byte, 16)
		if _, e := rand.Read(b); e != nil {
			panic("random source unavailable")
		}
		b[6] = (b[6] & 15) | 64
		b[8] = (b[8] & 63) | 128
		nonce := fmt.Sprintf("%x-%x-%x-%x-%x", b[:4], b[4:6], b[6:8], b[8:10], b[10:])
		h := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(h, "%s\n%s\n%s\n%s\n%s\n%s", stamp, nonce, session, r.Method, r.URL.RequestURI(), digest(string(body)))
		pr.Out.Header.Set("X-Room-Time", stamp)
		pr.Out.Header.Set("X-Room-Nonce", nonce)
		pr.Out.Header.Set("X-Room-Session", session)
		pr.Out.Header.Set("X-Room-Signature", hex.EncodeToString(h.Sum(nil)))
		if r.URL.Path == "/rooms/" {
			pr.Out.Header.Del("Accept-Encoding")
		}
	}, ModifyResponse: func(resp *http.Response) error {
		resp.Header.Set("Cache-Control", "no-store")
		resp.Header.Del("X-Portal-Cache")
		if r.URL.Path == "/rooms/" && resp.StatusCode == 200 {
			return guardPrivateHTML(resp)
		}
		return nil
	}, ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) { fail(w, 502, "协作房间暂时不可用") }}
	proxy.ServeHTTP(w, r)
}
