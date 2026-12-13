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

func TestClaudeFileDownloads(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	key := strings.Repeat("k", 32)
	data := strings.Repeat("abc", 2<<20)
	hits := 0
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("browser credentials leaked")
		}
		mac := hmac.New(sha256.New, []byte(key))
		fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%s", r.Header.Get("X-Claude-Time"), r.Header.Get("X-Claude-Nonce"), r.Method, r.URL.RequestURI(), digest(""))
		if hex.EncodeToString(mac.Sum(nil)) != r.Header.Get("X-Claude-Signature") {
			t.Error("file signature invalid")
		}
		if strings.HasSuffix(r.URL.Path, "/files") {
			w.Header().Set("Content-Type", "application/json")
			io.WriteString(w, `{"entries":[]}`)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Length", fmt.Sprint(len(data)))
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''%E4%BA%A7%E5%87%BA.txt")
		if r.URL.Query().Get("path") == "bad" {
			w.Header().Set("Content-Disposition", `attachment; filename="../secret"`)
		}
		if r.Method != "HEAD" {
			io.WriteString(w, data)
		}
	}))
	defer worker.Close()
	t.Setenv("CLAUDE_FILES_URL", worker.URL)
	t.Setenv("CLAUDE_RUNTIME_URL", "http://127.0.0.1:1")
	t.Setenv("CLAUDE_GATEWAY_KEY", key)
	path := "/portal-api/claude/projects/12345678-1234-1234-1234-123456789abc/"
	if request(a, "GET", path+"download?path=a", "", nil, "").Code != 401 || hits != 0 {
		t.Fatal("anonymous file access")
	}
	for _, action := range []string{"download", "archive"} {
		w := request(a, "GET", path+action+"?path=%E4%BA%A7%E5%87%BA.txt", "", c, "")
		if w.Code != 200 || w.Body.String() != data || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("large binary download failed", w.Code)
		}
		if !strings.Contains(w.Header().Get("Content-Disposition"), "filename*=") {
			t.Fatal("unicode filename lost")
		}
	}
	if w := request(a, "HEAD", path+"download?path=a", "", c, ""); w.Code != 200 || w.Body.Len() != 0 {
		t.Fatal("HEAD failed", w.Code)
	}
	if request(a, "GET", path+"download?path=bad", "", c, "").Code != 502 {
		t.Fatal("unsafe filename accepted")
	}
	if request(a, "GET", path+"files", "", c, "").Code != 200 {
		t.Fatal("file listing unavailable")
	}
	if request(a, "POST", path+"download", "", c, a.origin).Code != 404 {
		t.Fatal("write endpoint exposed")
	}
	if request(a, "GET", "/portal-api/claude/status", "", c, "").Code != 502 {
		t.Fatal("runtime request went to files service")
	}
	before := hits
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if request(a, "GET", path+"files", "", c, "").Code != 401 || hits != before {
		t.Fatal("revoked file access")
	}
}
