package main

import (
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCodexHTMLSharedAppearanceAndCompression(t *testing.T) {
	a := testApp(t)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("ETag", `"before-injection"`)
		w.Header().Set("Content-Encoding", "gzip")
		writer := gzip.NewWriter(w)
		defer writer.Close()
		writer.Write([]byte(`<html><head><script src="/portal-assets/session-guard.js"></script></head><body>console</body></html>`))
	}))
	defer backend.Close()
	t.Setenv("CODEX_RELAY_URL", backend.URL)
	t.Setenv("CODEX_GATEWAY_KEY", strings.Repeat("g", 64))
	c := loginCookie(t, a)
	r := httptest.NewRequest("GET", "/codex/", nil)
	r.AddCookie(c)
	r.Header.Set("Accept-Encoding", "br,gzip")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 200 || w.Header().Get("Content-Encoding") != "" || w.Header().Get("ETag") != "" {
		t.Fatal(w.Code, w.Header())
	}
	body := w.Body.String()
	if strings.Count(body, "/portal-assets/session-guard.js") != 1 || !strings.Contains(body, "/portal-assets/theme.js") || !strings.Contains(body, "/portal-assets/theme.css") {
		t.Fatal("missing or duplicate document integration")
	}
}

func TestCodexProxySessionAndDeviceSeparation(t *testing.T) {
	a := testApp(t)
	hits := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if _, e := r.Cookie("portal_session"); e == nil {
			t.Error("portal cookie leaked")
		}
		if strings.HasPrefix(r.URL.Path, "/codex/agent/") {
			if r.Header.Get("X-Qizhan-Signature") != "" {
				t.Error("device forged browser identity")
			}
			if r.Header.Get("Authorization") != "Bearer device-token" {
				t.Error("device token missing")
			}
		} else {
			if r.Header.Get("Authorization") != "" || r.Header.Get("X-Qizhan-Signature") == "forged" || r.Header.Get("X-Qizhan-Signature") == "" {
				t.Error("browser auth not replaced")
			}
			if len(r.Header.Get("X-Qizhan-Session")) != 64 {
				t.Error("session digest missing")
			}
		}
		w.WriteHeader(200)
	}))
	defer backend.Close()
	t.Setenv("CODEX_RELAY_URL", backend.URL)
	t.Setenv("CODEX_GATEWAY_KEY", strings.Repeat("g", 64))
	for _, p := range []string{"/codex/api/devices", "/codex/api/events", "/codex/assets/app.js"} {
		if w := request(a, "GET", p, "", nil, ""); w.Code != 401 {
			t.Fatal("unauthorized", p, w.Code)
		}
	}
	if w := request(a, "GET", "/codex/", "", nil, ""); w.Code != 200 || !strings.Contains(w.Body.String(), "/portal-assets/access.js") {
		t.Fatal(w.Code)
	}
	c := loginCookie(t, a)
	if w := request(a, "POST", "/codex/api/rpc", "{}", c, "https://evil.test"); w.Code != 403 {
		t.Fatal("CSRF", w.Code)
	}
	r := httptest.NewRequest("POST", "/codex/api/rpc", strings.NewReader("{}"))
	r.AddCookie(c)
	r.Header.Set("Origin", a.origin)
	r.Header.Set("X-Qizhan-Signature", "forged")
	r.Header.Set("Authorization", "Bearer not-to-relay")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	r = httptest.NewRequest("GET", "/codex/agent/connect?id=fixture", nil)
	r.Header.Set("Authorization", "Bearer device-token")
	r.Header.Set("X-Qizhan-Signature", "forged")
	w = httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	if w := request(a, "POST", "/codex/agent/enroll", "{}", c, a.origin); w.Code != 403 {
		t.Fatal("browser reached device enrollment")
	}
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if w := request(a, "GET", "/codex/api/events", "", c, ""); w.Code != 401 {
		t.Fatal("logout did not revoke remote access")
	}
	if hits != 2 {
		t.Fatal("unexpected upstream requests", hits)
	}
}

func TestCodexStaticCacheCannotOutliveAuthentication(t *testing.T) {
	a := testApp(t)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-cache")
		w.Header().Set("X-Portal-Cache", "immutable") // never trust upstream cache markers
		w.Header().Set("ETag", `"asset"`)
		if r.Header.Get("If-None-Match") == `"asset"` {
			w.WriteHeader(304)
			return
		}
		w.Write([]byte("asset"))
	}))
	defer backend.Close()
	t.Setenv("CODEX_RELAY_URL", backend.URL)
	t.Setenv("CODEX_GATEWAY_KEY", strings.Repeat("g", 64))
	cookie := loginCookie(t, a)
	for _, path := range []string{"/codex/assets/app-ABCD1234.js", "/codex/assets/nunito.1234-ABCD1234.woff2"} {
		for _, conditional := range []bool{false, true} {
			r := httptest.NewRequest("GET", path, nil)
			r.AddCookie(cookie)
			if conditional {
				r.Header.Set("If-None-Match", `"asset"`)
			}
			w := httptest.NewRecorder()
			a.ServeHTTP(w, r)
			if w.Header().Get("Cache-Control") != "private, no-cache" || len(w.Header().Values("Cache-Control")) != 1 || w.Header().Get("X-Portal-Cache") != "revalidate" {
				t.Fatal(w.Header())
			}
			if conditional && w.Code != 304 {
				t.Fatal("conditional request lost")
			}
		}
	}
	for _, path := range []string{"/codex/", "/codex/api/events", "/codex/assets/app.js", "/codex/service-worker.js"} {
		w := request(a, "GET", path, "", cookie, "")
		if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Portal-Cache") != "" {
			t.Fatalf("private cache escaped: %s %v", path, w.Header())
		}
	}
	request(a, "POST", "/portal-api/logout", "{}", cookie, a.origin)
	r := httptest.NewRequest("GET", "/codex/assets/app-ABCD1234.js", nil)
	r.AddCookie(cookie)
	r.Header.Set("If-None-Match", `"asset"`)
	w := httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 401 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("logged out asset revalidated")
	}
}

func TestAgyEntryRequiresPortalLogin(t *testing.T) {
	a := testApp(t)
	w := request(a, "GET", "/agy/", "", nil, "")
	if w.Code != 200 || strings.Contains(w.Body.String(), "agy 遥控台") {
		t.Fatal("anonymous entry leaked console")
	}
	c := loginCookie(t, a)
	w = request(a, "GET", "/agy/", "", c, "")
	if w.Code != 307 || w.Header().Get("Location") != "/codex/?provider=agy" {
		t.Fatal("authenticated agy redirect failed", w.Code)
	}
}
