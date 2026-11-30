package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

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
