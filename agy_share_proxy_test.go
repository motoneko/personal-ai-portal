package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAgySharePublicGatewayIsNotOwner(t *testing.T) {
	a := testApp(t)
	key := strings.Repeat("k", 64)
	hits := 0
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Header.Get("Authorization") != "" {
			t.Error("authorization leaked")
		}
		for _, name := range []string{"portal_session", "qizhan_control"} {
			if _, e := r.Cookie(name); e == nil {
				t.Error("owner credential leaked", name)
			}
		}
		if c, e := r.Cookie("qizhan_share"); e != nil || c.Value != "guest" {
			t.Error("guest cookie absent")
		}
		session := digest("agy-share-gateway")
		if r.Header.Get("X-Qizhan-Session") != session {
			t.Error("wrong identity")
		}
		h := hmac.New(sha256.New, []byte(key))
		h.Write([]byte(r.Header.Get("X-Qizhan-Time") + "\n" + session + "\n" + r.Method + "\n" + r.URL.RequestURI()))
		if r.Header.Get("X-Qizhan-Signature") != hex.EncodeToString(h.Sum(nil)) {
			t.Error("invalid gateway proof")
		}
		w.Header().Set("X-Portal-Cache", "revalidate")
		w.Header().Set("Cache-Control", "public, max-age=3600")
		w.Write([]byte(`{"ok":true}`))
	}))
	defer backend.Close()
	t.Setenv("CODEX_GATEWAY_KEY", key)
	t.Setenv("CODEX_RELAY_URL", backend.URL)
	base := "/agy/s/" + strings.Repeat("a", 32) + "/"
	for _, p := range []string{base, base + "api/session", base + "api/events?after=2", base + "assets/share-ABCDEFGH.js"} {
		req := httptest.NewRequest("GET", p, nil)
		req.AddCookie(&http.Cookie{Name: "qizhan_share", Value: "guest"})
		req.AddCookie(&http.Cookie{Name: "portal_session", Value: "owner"})
		req.AddCookie(&http.Cookie{Name: "qizhan_control", Value: "owner-control"})
		req.Header.Set("Authorization", "Bearer owner")
		req.Header.Set("X-Qizhan-Session", "forged")
		w := httptest.NewRecorder()
		a.ServeHTTP(w, req)
		if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" || w.Header().Get("X-Portal-Cache") != "" {
			t.Fatal(p, w.Code, w.Header())
		}
	}
	before := hits
	for _, p := range []string{base + "api/devices", base + "api/unlock", base + "api/pair", base + "assets/../index.html", "/agy/s/bad/api/session"} {
		req := httptest.NewRequest("GET", p, nil)
		w := httptest.NewRecorder()
		a.ServeHTTP(w, req)
		if w.Code == 200 {
			t.Fatal("unsupported public route", p)
		}
	}
	for _, origin := range []string{"", "https://evil.test"} {
		req := httptest.NewRequest("POST", base+"api/join", strings.NewReader(`{}`))
		req.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		a.ServeHTTP(w, req)
		if w.Code != 403 {
			t.Fatal("cross-origin accepted", w.Code)
		}
	}
	if hits != before {
		t.Fatal("blocked requests reached relay")
	}
	for _, p := range []string{"/codex/api/devices", "/portal-api/navigation", "/agy/"} {
		w := request(a, "GET", p, "", &http.Cookie{Name: "qizhan_share", Value: "guest"}, "")
		if w.Code == 200 && strings.Contains(w.Body.String(), "agy 遥控台") {
			t.Fatal("guest exposed owner navigation")
		}
	}
}
