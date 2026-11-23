package main

import (
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
)

// All Streamlit endpoints (including uploads, media and WebSocket upgrades)
// must pass through the owner's existing portal session.
func (a *app) quantProxy(w http.ResponseWriter, r *http.Request) {
	if !a.authenticated(r) {
		if r.Method == "GET" && (r.URL.Path == "/quant" || r.URL.Path == "/quant/") {
			http.Redirect(w, r, "/portal-login/?next=quant", http.StatusSeeOther)
		} else {
			fail(w, 401, "请先登录个人空间")
		}
		return
	}
	if r.URL.Path == "/quant" {
		http.Redirect(w, r, "/quant/", 308)
		return
	}
	origin := r.Header.Get("Origin")
	upgrade := strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
	if (origin != "" && origin != a.origin) || ((upgrade || (r.Method != "GET" && r.Method != "HEAD")) && origin != a.origin) {
		fail(w, 403, "来源校验失败")
		return
	}
	target, err := url.Parse(env("QUANT_URL", "http://quant-platform:8501"))
	if err != nil || target.Host == "" {
		fail(w, 503, "量化服务未配置")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 11<<20)
	proxy := &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(target)
			pr.Out.Host = pr.In.Host
			pr.Out.Header.Del("Authorization")
			pr.Out.Header.Del("X-Portal-Client-IP")
			pr.Out.Header.Del("X-Forwarded-User")
			pr.Out.Header.Del("Cookie")
			for _, c := range pr.In.Cookies() {
				if c.Name == "_streamlit_xsrf" {
					pr.Out.AddCookie(c)
				}
			}
			pr.Out.Header.Set("X-Forwarded-Proto", "https")
			pr.Out.Header.Set("X-Forwarded-Host", pr.In.Host)
		},
		ModifyResponse: func(resp *http.Response) error {
			resp.Header.Set("Cache-Control", "no-store")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			fail(w, 502, "量化服务暂时不可用，请稍后重试")
		},
	}
	// Streamlit manages its own script/styles; the portal's React CSP is incompatible.
	// Keep same-origin framing, nosniff and no-store protections.
	w.Header().Set("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'")
	w.Header().Set("X-Frame-Options", "SAMEORIGIN")
	proxy.ServeHTTP(w, r)
}
