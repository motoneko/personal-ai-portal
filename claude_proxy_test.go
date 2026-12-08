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

func TestClaudePortalOnlyGateway(t *testing.T) {
	a := testApp(t)
	key := strings.Repeat("k", 32)
	hits := 0
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		body, _ := io.ReadAll(r.Body)
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("browser credentials forwarded")
		}
		mac := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%s", r.Header.Get("X-Claude-Time"), r.Header.Get("X-Claude-Nonce"), r.Method, r.URL.RequestURI(), digest(string(body)))
		if hex.EncodeToString(mac.Sum(nil)) != r.Header.Get("X-Claude-Signature") {
			t.Error("invalid signature")
		}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"ok":true}`)
	}))
	defer worker.Close()
	t.Setenv("CLAUDE_RUNTIME_URL", worker.URL)
	t.Setenv("CLAUDE_GATEWAY_KEY", key)
	if w := request(a, "GET", "/claude/", "", nil, ""); w.Code != 200 || strings.Contains(w.Body.String(), "Claude") {
		t.Fatal("private module disclosed")
	}
	if request(a, "GET", "/portal-api/claude/status", "", nil, "").Code != 401 {
		t.Fatal("anonymous API")
	}
	c := loginCookie(t, a)
	if request(a, "POST", "/portal-api/claude/auth/login", "{}", c, "https://evil.test").Code != 403 {
		t.Fatal("cross-origin command")
	}
	for _, path := range []string{"/agent/enroll", "/exec", "/terminals/../../health", "/health"} {
		if request(a, "POST", "/portal-api/claude"+path, "{}", c, a.origin).Code == 200 {
			t.Fatal("unexpected endpoint", path)
		}
	}
	if hits != 0 {
		t.Fatal("worker reached without permission")
	}
	for _, path := range []string{"/status", "/projects", "/sessions?project=abc&offset=5"} {
		if w := request(a, "GET", "/portal-api/claude"+path, "", c, ""); w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	if request(a, "POST", "/portal-api/claude/auth/login", "{}", c, a.origin).Code != 200 {
		t.Fatal("login route unavailable")
	}
	before := hits
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if request(a, "GET", "/portal-api/claude/status", "", c, "").Code != 401 || hits != before {
		t.Fatal("logout failed to revoke runtime access")
	}
}
func TestClaudeMissingRuntimeAndOversizedInput(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	t.Setenv("CLAUDE_GATEWAY_KEY", "")
	if request(a, "GET", "/portal-api/claude/status", "", c, "").Code != 503 {
		t.Fatal("missing runtime not reported")
	}
	t.Setenv("CLAUDE_GATEWAY_KEY", strings.Repeat("k", 32))
	t.Setenv("CLAUDE_RUNTIME_URL", "http://127.0.0.1:1")
	if request(a, "POST", "/portal-api/claude/projects", strings.Repeat("a", 65537), c, a.origin).Code != 413 {
		t.Fatal("oversized request accepted")
	}
}
