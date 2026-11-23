package main

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNotesReadOnlyBoundary(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	root := t.TempDir()
	t.Setenv("PORTAL_NOTES_DIR", root)
	for _, dir := range []string{"ideas", ".obsidian", "private"} {
		if err := os.Mkdir(filepath.Join(root, dir), 0700); err != nil {
			t.Fatal(err)
		}
	}
	for name, content := range map[string]string{"ideas/岛屿.md": "# 岛屿\n一种安静的研究方法。", ".obsidian/hidden.md": "secret", "private/.hidden.md": "secret", "too-large.md": strings.Repeat("x", noteLimit+1), "image.svg": "<svg/>"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	outside := t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret.md"), []byte("outside secret"), 0600)
	os.Symlink(outside, filepath.Join(root, "escape"))
	os.Symlink(filepath.Join(root, "ideas", "岛屿.md"), filepath.Join(root, "alias.md"))
	if w := request(a, "GET", "/portal-api/notes", "", nil, ""); w.Code != http.StatusUnauthorized {
		t.Fatal("anonymous notes access", w.Code)
	}
	w := request(a, "GET", "/portal-api/notes?q="+url.QueryEscape("研究"), "", c, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "岛屿.md") || !strings.Contains(w.Body.String(), "研究方法") {
		t.Fatal(w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("notes must not cache")
	}
	w = request(a, "GET", "/portal-api/notes", "", c, "")
	if strings.Contains(w.Body.String(), "secret") || strings.Contains(w.Body.String(), "alias.md") || strings.Contains(w.Body.String(), "hidden.md") {
		t.Fatal("excluded file leaked")
	}
	for _, p := range []string{"../secret.md", "escape/secret.md", "alias.md", ".obsidian/hidden.md", "private/.hidden.md", "image.svg", "too-large.md", "/etc/passwd", "ideas\\岛屿.md"} {
		w = request(a, "GET", "/portal-api/notes?path="+url.QueryEscape(p), "", c, "")
		if w.Code != 404 {
			t.Fatalf("unsafe note %q: %d", p, w.Code)
		}
	}
	w = request(a, "GET", "/portal-api/notes?path="+url.QueryEscape("ideas/岛屿.md"), "", c, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), "研究方法") {
		t.Fatal("cannot read note", w.Code)
	}
	for _, method := range []string{"POST", "PUT", "DELETE"} {
		if w := request(a, method, "/portal-api/notes", "{}", c, a.origin); w.Code != 405 {
			t.Fatal("notes writable", method, w.Code)
		}
	}
	request(a, "POST", "/portal-api/logout", "{}", c, a.origin)
	if w := request(a, "GET", "/portal-api/notes?path=ideas/test.md", "", c, ""); w.Code != 401 {
		t.Fatal("logged-out access")
	}
}

func TestNotesConnectionAndRetiredRoutes(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	t.Setenv("PORTAL_NOTES_DIR", "")
	if w := request(a, "GET", "/portal-api/notes", "", c, ""); !strings.Contains(w.Body.String(), "unconfigured") {
		t.Fatal(w.Body.String())
	}
	t.Setenv("PORTAL_NOTES_DIR", filepath.Join(t.TempDir(), "missing"))
	if w := request(a, "GET", "/portal-api/notes", "", c, ""); w.Code != 503 {
		t.Fatal(w.Code)
	}
	for _, p := range []string{"/read", "/read/", "/lab", "/lab/"} {
		w := request(a, "GET", p, "", nil, "")
		if w.Code != 303 || w.Header().Get("Location") != "/notes/" {
			t.Fatal("retired route", p, w.Code)
		}
	}
}
