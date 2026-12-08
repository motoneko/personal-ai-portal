package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRoomsGatewayProtectsPagesCookiesAndSignedBody(t *testing.T) {
	a := testApp(t)
	key := strings.Repeat("r", 32)
	hits := 0
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		body, _ := io.ReadAll(r.Body)
		if _, e := r.Cookie("portal_session"); e == nil || r.Header.Get("Authorization") != "" {
			t.Error("portal credential forwarded")
		}
		if strings.HasPrefix(r.URL.Path, "/codex/api/rooms/") {
			if c, e := r.Cookie("qizhan_control"); e != nil || c.Value != "control-only" {
				t.Error("control cookie lost")
			}
		} else if r.Header.Get("Cookie") != "" {
			t.Error("asset received control cookie")
		}
		mac := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%s\n%s", r.Header.Get("X-Room-Time"), r.Header.Get("X-Room-Nonce"), r.Header.Get("X-Room-Session"), r.Method, r.URL.RequestURI(), digest(string(body)))
		if hex.EncodeToString(mac.Sum(nil)) != r.Header.Get("X-Room-Signature") {
			t.Error("signature mismatch")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"ok":true}`)
	}))
	defer worker.Close()
	t.Setenv("ROOMS_URL", worker.URL)
	t.Setenv("ROOMS_GATEWAY_KEY", key)
	for _, path := range []string{"/rooms/", "/rooms/assets/app.js"} {
		w := request(a, "GET", path, "", nil, "")
		if strings.Contains(w.Body.String(), "协作房间") || hits != 0 {
			t.Fatal("anonymous room disclosure")
		}
	}
	if request(a, "GET", "/codex/api/rooms/rooms", "", nil, "").Code != 401 {
		t.Fatal("anonymous API accepted")
	}
	c := loginCookie(t, a)
	if request(a, "POST", "/codex/api/rooms/rooms", "{}", c, "https://evil.test").Code != 403 {
		t.Fatal("cross-origin mutation")
	}
	req := httptest.NewRequest("POST", "/codex/api/rooms/rooms?x=1", strings.NewReader(`{"name":"private"}`))
	req.AddCookie(c)
	req.AddCookie(&http.Cookie{Name: "qizhan_control", Value: "control-only"})
	req.AddCookie(&http.Cookie{Name: "unrelated", Value: "private"})
	req.Header.Set("Origin", a.origin)
	req.Header.Set("Authorization", "Bearer malicious")
	req.Header.Set("X-Room-Signature", "forged")
	w := httptest.NewRecorder()
	a.ServeHTTP(w, req)
	if w.Code != 200 || hits != 1 {
		t.Fatal(w.Code, w.Body.String(), hits)
	}
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if request(a, "GET", "/codex/api/rooms/rooms", "", c, "").Code != 401 || hits != 1 {
		t.Fatal("logout did not revoke rooms")
	}
}
