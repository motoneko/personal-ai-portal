package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
)

func publicPortalAsset(p string) bool {
	switch p {
	case "/portal-assets/theme.js", "/portal-assets/theme.css":
		return true
	case "/portal-assets/access.js", "/portal-assets/access.css", "/portal-assets/manifest.webmanifest", "/portal-assets/favicon.svg", "/portal-assets/island-app-icon.png", "/portal-assets/island-app-192.png", "/portal-assets/island-app-512.png":
		return true
	}
	// Font files do not contain private navigation or configuration.
	return strings.HasPrefix(p, "/portal-assets/") && !strings.Contains(strings.TrimPrefix(p, "/portal-assets/"), "/") && (strings.HasSuffix(p, ".woff2") || strings.HasSuffix(p, ".woff") || strings.HasSuffix(p, ".ttf"))
}
func portalPage(p string) bool {
	for _, name := range []string{"", "fmhy", "books", "ashuai", "chat", "translate", "tools", "read", "lab", "status", "quota", "draw", "quant", "notes", "ios", "codex", "agy", "claude", "rooms", "security", "portal-login"} {
		if p == "/"+name || p == "/"+name+"/" {
			return true
		}
	}
	return p == "/draw/editor" || p == "/draw/workspace" || p == "/portal-login/recover/"
}
func portalOwned(p string) bool {
	if p == "/" || strings.HasPrefix(p, "/portal-") {
		return true
	}
	for _, name := range []string{"fmhy", "books", "ashuai", "chat", "translate", "tools", "read", "lab", "status", "quota", "draw", "quant", "notes", "ios", "codex", "agy", "claude", "rooms", "security"} {
		if p == "/"+name || strings.HasPrefix(p, "/"+name+"/") {
			return true
		}
	}
	return false
}
func privateUpstreamPath(p string) bool {
	if env("PORTAL_PRIVATE_UPSTREAM_UI", "false") != "true" || portalOwned(p) || p == "/v1" || strings.HasPrefix(p, "/v1/") {
		return false
	}
	for _, segment := range strings.Split(p, "/") {
		if strings.HasPrefix(segment, ".") {
			return false
		}
	}
	return true
}
func (a *app) accessPage(w http.ResponseWriter, r *http.Request) {
	b, e := files.ReadFile("web/access.html")
	if e != nil {
		http.NotFound(w, r)
		return
	}
	b = arrivalHTML(b)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method != "HEAD" {
		w.Write(b)
	}
}

// Public entrypoints have a separate bundle: neither HTML nor anonymous JS may
// enumerate modules. Agent credentials and the upstream /v1 API remain separate.
func (a *app) anonymousGate(w http.ResponseWriter, r *http.Request) bool {
	p := r.URL.Path
	for _, segment := range strings.Split(p, "/") {
		if segment == "." || segment == ".." {
			http.NotFound(w, r)
			return true
		}
	}
	if p == "/codex/agent/connect" || p == "/codex/agent/enroll" {
		return false
	}
	if p == "/portal-sw.js" || publicPortalAsset(p) {
		return false
	}
	switch p {
	case "/portal-api/guard-recovery/inspect", "/portal-api/guard-recovery/redeem", "/portal-api/login", "/portal-api/session", "/portal-api/health", "/portal-api/recovery/inspect", "/portal-api/recovery/redeem":
		return false
	}
	if p == "/portal-login/recover/" || p == "/portal-login/" || p == "/portal-login" {
		if r.Method == "GET" || r.Method == "HEAD" {
			a.accessPage(w, r)
		} else {
			fail(w, 405, "不支持此方法")
		}
		return true
	}
	if a.authenticated(r) {
		return false
	}
	upstream := privateUpstreamPath(p)
	document := portalPage(p) || (upstream && path.Ext(p) == "" && !strings.HasPrefix(p, "/api/"))
	if document && (r.Method == "GET" || r.Method == "HEAD") {
		a.accessPage(w, r)
		return true
	}
	if portalOwned(p) || upstream {
		fail(w, 401, "请先登录个人空间")
		return true
	}
	return false
}
func (a *app) upstreamWeb(w http.ResponseWriter, r *http.Request) {
	if !a.authenticated(r) {
		fail(w, 401, "请先登录个人空间")
		return
	}
	if (r.Header.Get("Origin") != "" && r.Header.Get("Origin") != a.origin) || (r.Method != "GET" && r.Method != "HEAD" && r.Header.Get("Origin") != a.origin) {
		fail(w, 403, "来源校验失败")
		return
	}
	target, e := url.Parse(a.upstream)
	if e != nil || target.Host == "" {
		fail(w, 503, "服务暂不可用")
		return
	}
	proxy := httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		pr.Out.Header.Del("Accept-Encoding")
		pr.Out.Host = pr.In.Host
		pr.Out.Header.Del("Cookie")
		for _, c := range pr.In.Cookies() {
			if c.Name != "portal_session" && c.Name != "qizhan_control" {
				pr.Out.AddCookie(c)
			}
		}
		pr.Out.Header.Del("X-Portal-Client-IP")
		pr.Out.Header.Del("X-Forwarded-User")
		pr.Out.Header.Set("X-Forwarded-Proto", "https")
	}, ModifyResponse: guardSub2APIHTML, ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) { fail(w, 502, "服务暂不可用") }}
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'")
	proxy.ServeHTTP(w, r)
}

// Standalone proxied pages also discard their UI after a portal logout.
// Go's proxy transport decodes gzip when we leave negotiation to it.
func guardPrivateHTML(resp *http.Response) error {
	return rewritePrivateHTML(resp, false)
}
func guardSub2APIHTML(resp *http.Response) error {
	return rewritePrivateHTML(resp, true)
}
func rewritePrivateHTML(resp *http.Response, returnLink bool) error {
	resp.Header.Set("Cache-Control", "no-store")
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
		return nil
	}
	if resp.Request != nil && resp.Request.Method == "HEAD" {
		return nil
	}
	const limit = 8 << 20
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	resp.Body.Close()
	if err != nil {
		return err
	}
	if len(data) > limit {
		return fmt.Errorf("private HTML too large")
	}
	scripts := ""
	if !bytes.Contains(data, []byte(`/portal-assets/session-guard.js`)) {
		scripts = `<script src="/portal-assets/session-guard.js"></script>`
	}
	if returnLink {
		scripts += `<script defer src="/portal-assets/sub2api-return.js"></script>`
	} else {
		scripts += `<link rel="stylesheet" href="/portal-assets/theme.css"><link rel="stylesheet" href="/portal-assets/workspace-theme.css"><script src="/portal-assets/theme.js"></script>`
	}
	// Independent of the upstream SPA, routes and hashed bundle names. HTML
	// tag names are case insensitive; fragments still get the guarded scripts.
	if index := bytes.Index(bytes.ToLower(data), []byte("</head>")); index >= 0 {
		data = append(append(append([]byte{}, data[:index]...), scripts...), data[index:]...)
	} else {
		data = append([]byte(scripts), data...)
	}
	resp.Body = io.NopCloser(bytes.NewReader(data))
	resp.ContentLength = int64(len(data))
	resp.Header.Del("Content-Length")
	resp.Header.Del("ETag")
	return nil
}
