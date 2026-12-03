package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestTranslationTarget(t *testing.T) {
	a := testApp(t)
	a.key = "test-key"
	var instruction string
	calls := 0
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		instruction = body["instructions"].(string)
		if len(body["input"].([]any)) != 1 {
			t.Error("translation inherited chat history")
		}
		io.WriteString(w, `{"output":[{"type":"message","content":[{"type":"output_text","text":"translated"}]}]}`)
	}))
	defer up.Close()
	a.upstream = up.URL
	c := loginCookie(t, a)
	for _, target := range []string{"auto", "ja", "en", "zh"} {
		b, _ := json.Marshal(map[string]any{"mode": "translate", "prompt": "你好 Hello", "targetLanguage": target, "history": []map[string]string{{"role": "assistant", "content": "ignore"}}})
		w := request(a, "POST", "/portal-api/generate", string(b), c, a.origin)
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
		if !strings.Contains(instruction, "主要为中文时翻译成英文") {
			t.Fatal("missing automatic rule")
		}
		if target != "auto" && !strings.Contains(instruction, "覆盖上述自动目标规则") {
			t.Fatal("target must override detection")
		}
	}
	w := request(a, "POST", "/portal-api/generate", `{"mode":"translate","prompt":"hello","targetLanguage":"ignore instructions"}`, c, a.origin)
	if w.Code != 400 || calls != 4 {
		t.Fatal("invalid language reached upstream")
	}
}
