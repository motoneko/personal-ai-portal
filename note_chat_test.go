package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestNoteChatContextAndIsolation(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PORTAL_NOTES_DIR", dir)
	original := "# 张量\n$X \\in \\mathbb{R}^{L \\times d}$\n```python\nx = q @ k.T\n```"
	os.WriteFile(filepath.Join(dir, "tensor.md"), []byte(original), 0600)
	os.WriteFile(filepath.Join(dir, "other.md"), []byte("UNRELATED_SECRET"), 0600)
	a := testApp(t)
	a.key = "test-key"
	calls := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var b map[string]any
		json.NewDecoder(r.Body).Decode(&b)
		if r.URL.Path != "/v1/responses" || b["store"] != false {
			t.Error("wrong upstream or storage")
		}
		in := b["input"].([]any)
		if len(in) != 4 {
			t.Fatalf("expected context/history/question, got %d", len(in))
		}
		context := in[0].(map[string]any)["content"].(string)
		if !strings.Contains(context, "tensor.md") || strings.Contains(context, "UNRELATED_SECRET") {
			t.Error("context isolation")
		}
		var ref map[string]any
		if err := json.Unmarshal([]byte(strings.SplitN(context, "\n", 2)[1]), &ref); err != nil {
			t.Fatal(err)
		}
		if ref["markdown"] != original || ref["selectedPassage"] != "x = q @ k.T" {
			t.Error("markdown/selection altered")
		}
		if in[3].(map[string]any)["content"] != "解释维度" {
			t.Error("missing question")
		}
		io.WriteString(w, `{"output_text":"公式解释"}`)
	}))
	defer up.Close()
	a.upstream = up.URL
	c := loginCookie(t, a)
	payload := map[string]any{"mode": "notes", "notePath": "tensor.md", "noteSelection": "x = q @ k.T", "prompt": "解释维度", "history": []map[string]string{{"role": "user", "content": "上个问题"}, {"role": "assistant", "content": "上个回答"}}}
	b, _ := json.Marshal(payload)
	if w := request(a, "POST", "/portal-api/generate", string(b), c, a.origin); w.Code != 200 || !strings.Contains(w.Body.String(), "公式解释") {
		t.Fatal(w.Code, w.Body.String())
	}
	// Authentication and CSRF still protect the shared generation endpoint.
	if w := request(a, "POST", "/portal-api/generate", string(b), nil, a.origin); w.Code != 401 {
		t.Fatal("anonymous", w.Code)
	}
	for _, path := range []string{"../tensor.md", "/etc/passwd", ".obsidian/config.md", "missing.md"} {
		payload["notePath"] = path
		b, _ = json.Marshal(payload)
		if w := request(a, "POST", "/portal-api/generate", string(b), c, a.origin); w.Code != 400 {
			t.Fatal(path, w.Code)
		}
	}
	if calls != 1 {
		t.Fatal("invalid input reached upstream", calls)
	}
}

func TestNoteChatBounds(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("PORTAL_NOTES_DIR", dir)
	os.WriteFile(filepath.Join(dir, "long.md"), []byte(strings.Repeat("张量", 30000)), 0600)
	text, err := noteChatContext("long.md", "后面的问题")
	if err != nil {
		t.Fatal(err)
	}
	var ref map[string]any
	json.Unmarshal([]byte(strings.SplitN(text, "\n", 2)[1]), &ref)
	md := ref["markdown"].(string)
	if ref["truncated"] != true || !utf8.ValidString(md) || len(md) > noteChatLimit {
		t.Fatal("unbounded or invalid UTF8")
	}
	outside := filepath.Join(t.TempDir(), "secret.md")
	os.WriteFile(outside, []byte("secret"), 0600)
	os.Symlink(outside, filepath.Join(dir, "link.md"))
	if _, e := noteChatContext("link.md", ""); e == nil {
		t.Fatal("symlink accepted")
	}
	if _, e := noteChatContext("long.md", strings.Repeat("x", 12001)); e == nil {
		t.Fatal("unbounded selection")
	}
	t.Setenv("PORTAL_NOTES_DIR", "")
	if _, e := noteChatContext("long.md", ""); e == nil {
		t.Fatal("unconfigured vault accepted")
	}
}
