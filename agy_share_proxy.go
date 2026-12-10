package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httputil"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var agyShareRoute = regexp.MustCompile(`^/agy/s/[a-f0-9]{32}/(?:|api/(?:join|session|events|rpc)|assets/[A-Za-z0-9][A-Za-z0-9_.-]*-[A-Z0-9]{8}\.(?:js|css|woff2?|ttf|svg))$`)

// This is a separate gateway identity, never a portal owner session. The relay
// requires a scoped share cookie for all data and operations. No portal cookie,
// control grant, Authorization or caller-supplied gateway proof is forwarded.
func (a *app) agyShareProxy(w http.ResponseWriter, r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/agy/s/") {
		return false
	}
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Cache-Control", "no-store")
	if !agyShareRoute.MatchString(r.URL.Path) || r.URL.RawPath != "" {
		http.NotFound(w, r)
		return true
	}
	if r.Method != "GET" && r.Method != "POST" {
		fail(w, 405, "不支持的请求")
		return true
	}
	if r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin || r.Method == "POST" && r.Header.Get("Origin") != a.origin {
		fail(w, 403, "来源校验失败")
		return true
	}
	key := env("CODEX_GATEWAY_KEY", "")
	target, err := url.Parse(env("CODEX_RELAY_URL", "http://qizhan-codex-remote:8094"))
	if len(key) < 32 || err != nil || target.Host == "" {
		fail(w, 503, "分享服务暂时不可用")
		return true
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.Host = target.Host
		for _, k := range []string{"Cookie", "Authorization", "X-Qizhan-Time", "X-Qizhan-Session", "X-Qizhan-Signature", "X-Forwarded-User", "X-Portal-Client-IP", "X-Forwarded-For"} {
			pr.Out.Header.Del(k)
		}
		if c, e := r.Cookie("qizhan_share"); e == nil {
			pr.Out.AddCookie(c)
		}
		session := digest("agy-share-gateway")
		ts := strconv.FormatInt(time.Now().Unix(), 10)
		h := hmac.New(sha256.New, []byte(key))
		h.Write([]byte(ts + "\n" + session + "\n" + r.Method + "\n" + r.URL.RequestURI()))
		pr.Out.Header.Set("X-Qizhan-Time", ts)
		pr.Out.Header.Set("X-Qizhan-Session", session)
		pr.Out.Header.Set("X-Qizhan-Signature", hex.EncodeToString(h.Sum(nil)))
	}, ModifyResponse: func(resp *http.Response) error {
		resp.Header.Del("X-Portal-Cache")
		resp.Header.Set("Cache-Control", "no-store")
		resp.Header.Set("Referrer-Policy", "no-referrer")
		return nil
	}, ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) {
		fail(w, 502, "分享服务暂时不可用，请稍后重试")
	}}
	proxy.ServeHTTP(w, r)
	return true
}
