package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAnonymousSiteDoesNotDiscloseModules(t *testing.T) {
	a := testApp(t)
	t.Setenv("PORTAL_PRIVATE_UPSTREAM_UI", "true")
	for _, p := range []string{"/", "/tools/", "/notes/", "/codex/", "/agy/", "/claude/", "/quant/", "/draw/editor", "/draw/workspace", "/admin/dashboard", "/login", "/unknown-page"} {
		w := request(a, "GET", p, "", nil, "")
		if w.Code != 200 || !strings.Contains(w.Body.String(), "/portal-assets/access.js") {
			t.Fatalf("generic login absent: %s %d", p, w.Code)
		}
		for _, private := range []string{"/portal-assets/app.js", "Codex", "Claude", "Obsidian", "量化", "额度", "Drawnix", "协作白板", "AI Space"} {
			if strings.Contains(w.Body.String(), private) {
				t.Fatalf("anonymous HTML exposed %s", private)
			}
		}
	}
	for _, p := range []string{"/portal-assets/app.js", "/portal-assets/app.css", "/portal-assets/drawing.js", "/board-assets/board.js", "/codex/assets/app.js", "/portal-api/navigation", "/api/v1/settings/public", "/assets/app.js"} {
		if w := request(a, "GET", p, "", nil, ""); w.Code != 401 {
			t.Fatalf("private resource exposed: %s %d", p, w.Code)
		}
	}
	w := request(a, "GET", "/portal-api/session", "", nil, "")
	var data map[string]any
	json.Unmarshal(w.Body.Bytes(), &data)
	if len(data) != 1 || data["authenticated"] != false {
		t.Fatal("anonymous session exposed configuration")
	}
	for _, p := range []string{"/v1/models", "/.env", "/.git/config"} {
		if w := request(a, "GET", p, "", nil, ""); w.Code != 404 {
			t.Fatal("unowned/hidden path handled", p, w.Code)
		}
	}
	c := loginCookie(t, a)
	if w := request(a, "GET", "/portal-api/navigation", "", c, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "Codex 遥控台") {
		t.Fatal("authenticated navigation unavailable")
	}
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if w := request(a, "GET", "/portal-assets/app.js", "", c, ""); w.Code != 401 {
		t.Fatal("logout retained private bundle access")
	}
}
func TestPrivateUpstreamRequiresPortalSession(t *testing.T) {
	a := testApp(t)
	t.Setenv("PORTAL_PRIVATE_UPSTREAM_UI", "true")
	hits := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if _, e := r.Cookie("portal_session"); e == nil {
			t.Error("portal cookie leaked")
		}
		if r.URL.Path != "/api/v1/profile" {
			t.Error("path changed")
		}
		w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()
	a.upstream = backend.URL
	if request(a, "GET", "/api/v1/profile", "", nil, "").Code != 401 || hits != 0 {
		t.Fatal("anonymous upstream reached")
	}
	c := loginCookie(t, a)
	if request(a, "GET", "/api/v1/profile", "", c, "").Code != 200 || hits != 1 {
		t.Fatal("private upstream unavailable")
	}
	if request(a, "POST", "/api/v1/profile", "{}", c, "https://evil.test").Code != 403 || hits != 1 {
		t.Fatal("upstream origin not protected")
	}
}

func TestProxiedHTMLGetsLogoutGuard(t *testing.T) {
	r := &http.Response{Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}, "ETag": {"old"}}, Body: io.NopCloser(strings.NewReader("<html><head></head><body>private</body></html>"))}
	if err := guardPrivateHTML(r); err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(r.Body)
	if !strings.Contains(string(body), "/portal-assets/session-guard.js") || r.Header.Get("Cache-Control") != "no-store" || r.Header.Get("ETag") != "" || r.ContentLength != int64(len(body)) {
		t.Fatal("proxied document not protected")
	}
	if !strings.Contains(string(body), "/portal-assets/theme.js") || !strings.Contains(string(body), "/portal-assets/theme.css") {
		t.Fatal("proxied page missing shared appearance")
	}
}

func TestUpstreamReturnLinkSurvivesDifferentHTMLVersions(t *testing.T) {
	for _, doc := range []string{"<html><head></head><body><div id='app-v1'></div></body></html>", "<!DOCTYPE html><HTML><HEAD></HEAD><BODY id='version2'></BODY></HTML>", "<main>new upstream fragment</main>"} {
		response := &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"text/html; charset=utf-8"}, "ETag": {"upstream"}}, Body: io.NopCloser(strings.NewReader(doc))}
		if err := guardSub2APIHTML(response); err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(response.Body)
		for _, script := range []string{"/portal-assets/session-guard.js", "/portal-assets/sub2api-return.js"} {
			if strings.Count(string(data), script) != 1 {
				t.Fatal("missing/duplicate independent script", string(data))
			}
		}
		if response.Header.Get("ETag") != "" || response.ContentLength != int64(len(data)) {
			t.Fatal("rewritten representation retained validator")
		}
	}
	for _, kind := range []string{"application/json", "text/event-stream", "application/javascript"} {
		response := &http.Response{Header: http.Header{"Content-Type": {kind}}, Body: io.NopCloser(strings.NewReader("upstream bytes"))}
		if err := guardSub2APIHTML(response); err != nil {
			t.Fatal(err)
		}
		data, _ := io.ReadAll(response.Body)
		if string(data) != "upstream bytes" {
			t.Fatal("non-HTML changed")
		}
	}
	response := &http.Response{Header: http.Header{"Content-Type": {"text/html"}}, Body: io.NopCloser(strings.NewReader("<head></head>"))}
	if err := guardPrivateHTML(response); err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(response.Body)
	if strings.Contains(string(data), "sub2api-return") {
		t.Fatal("return link injected into unrelated app")
	}
}
