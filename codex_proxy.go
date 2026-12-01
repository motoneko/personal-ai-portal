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

var codexVersionedAsset = regexp.MustCompile(`^/codex/assets/[A-Za-z0-9][A-Za-z0-9_.-]*-[A-Z0-9]{8}\.(js|css|woff2?|ttf|svg)$`)

// Agent endpoints authenticate with their own single-use pairing/device tokens.
// Every browser request is checked against the current portal session, including
// event polling, so logout revokes access without an independent long-lived JWT.
func (a *app) codexProxy(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	agent := path == "/codex/agent/connect" || path == "/codex/agent/enroll"
	if agent {
		if r.Header.Get("Origin") != "" {
			fail(w, 403, "设备连接不接受浏览器来源")
			return
		}
		if path == "/codex/agent/enroll" && r.Method != "POST" || path == "/codex/agent/connect" && r.Method != "GET" {
			fail(w, 405, "不支持的请求")
			return
		}
	} else {
		if !a.authenticated(r) {
			if r.Method == "GET" && (path == "/codex" || path == "/codex/") {
				http.Redirect(w, r, "/portal-login/?next=codex", 303)
			} else {
				fail(w, 401, "请先登录个人空间")
			}
			return
		}
		if path == "/codex" {
			http.Redirect(w, r, "/codex/", 308)
			return
		}
		if r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin || r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("Origin") != a.origin {
			fail(w, 403, "来源校验失败")
			return
		}
	}
	key := env("CODEX_GATEWAY_KEY", "")
	if len(key) < 32 {
		fail(w, 503, "遥控台尚未配置")
		return
	}
	target, e := url.Parse(env("CODEX_RELAY_URL", "http://qizhan-codex-remote:8094"))
	if e != nil || target.Host == "" {
		fail(w, 503, "遥控服务配置无效")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 8<<20)
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.Host = target.Host
		if path == "/codex/" {
			pr.Out.Header.Del("Accept-Encoding")
		}
		for _, k := range []string{"X-Qizhan-Time", "X-Qizhan-Session", "X-Qizhan-Signature", "X-Forwarded-User", "X-Portal-Client-IP"} {
			pr.Out.Header.Del(k)
		}
		pr.Out.Header.Del("Cookie")
		if !agent {
			pr.Out.Header.Del("Authorization")
			for _, c := range r.Cookies() {
				if c.Name == "qizhan_control" {
					pr.Out.AddCookie(c)
				}
			}
			c, _ := r.Cookie("portal_session")
			session := digest(c.Value)
			ts := strconv.FormatInt(time.Now().Unix(), 10)
			h := hmac.New(sha256.New, []byte(key))
			h.Write([]byte(ts + "\n" + session + "\n" + r.Method + "\n" + r.URL.RequestURI()))
			pr.Out.Header.Set("X-Qizhan-Time", ts)
			pr.Out.Header.Set("X-Qizhan-Session", session)
			pr.Out.Header.Set("X-Qizhan-Signature", hex.EncodeToString(h.Sum(nil)))
		}
		pr.Out.Header.Set("X-Forwarded-Proto", "https")
	}, ModifyResponse: func(resp *http.Response) error {
		resp.Header.Del("X-Portal-Cache")
		if !agent && path == "/codex/" {
			return guardPrivateHTML(resp)
		}
		if (r.Method == "GET" || r.Method == "HEAD") && codexVersionedAsset.MatchString(path) && (resp.StatusCode == 200 || resp.StatusCode == 304) && resp.Header.Get("Cache-Control") == "private, no-cache" {
			resp.Header.Set("X-Portal-Cache", "revalidate")
		} else {
			resp.Header.Set("Cache-Control", "no-store")
		}
		return nil
	}, ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) { fail(w, 502, "遥控台暂时不可用") }}
	if strings.HasSuffix(path, "service-worker.js") {
		w.Header().Set("Service-Worker-Allowed", "/codex/")
	}
	// The proxy response owns this header; avoid retaining ServeHTTP's
	// default no-store alongside the authenticated revalidation policy.
	w.Header().Del("Cache-Control")
	proxy.ServeHTTP(w, r)
}
