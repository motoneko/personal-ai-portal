package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func listeningApp(t *testing.T) (*app, *http.Cookie, string) {
	t.Helper()
	a := testApp(t)
	dir := t.TempDir()
	t.Setenv("PORTAL_DB", filepath.Join(dir, "portal.db"))
	t.Setenv("PORTAL_NOTES_DIR", dir)
	if e := os.WriteFile(filepath.Join(dir, "tensor.md"), []byte("# 张量\n\n输入 $X\\in\\mathbb{R}^{L \\times d}$。\n\n```python\nx = input.reshape(8, 4096)\n```\n"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := a.initListening(); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() {
		a.listening.mu.Lock()
		if a.listening.cancel != nil {
			a.listening.cancel()
		}
		a.listening.mu.Unlock()
		for i := 0; i < 100; i++ {
			a.listening.mu.Lock()
			active := a.listening.active
			a.listening.mu.Unlock()
			if active == "" {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Error("worker did not stop")
	})
	return a, loginCookie(t, a), dir
}
func lessonInput(t *testing.T, a *app, c *http.Cookie) string {
	t.Helper()
	w := request(a, "GET", "/portal-api/listen?path=tensor.md", "", c, "")
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	var plan struct{ Source string }
	json.Unmarshal(w.Body.Bytes(), &plan)
	b, _ := json.Marshal(map[string]any{"path": "tensor.md", "source": plan.Source, "part": 0})
	return string(b)
}
func awaitLesson(t *testing.T, a *app, id, state string) lesson {
	t.Helper()
	deadline := time.Now().Add(4 * time.Second)
	for time.Now().Before(deadline) {
		l, e := a.getLesson(id)
		if e == nil && l.State == state {
			return l
		}
		time.Sleep(10 * time.Millisecond)
	}
	l, _ := a.getLesson(id)
	t.Fatalf("wanted %s, got %+v", state, l)
	return l
}
func TestLessonBoundaries(t *testing.T) {
	code := "```python\n" + strings.Repeat("# internal heading\n\n", 1000) + "```\n"
	math := "$$\n" + strings.Repeat("a + b\n\n", 2500) + "$$\n"
	parts := lessonParts("# Start\n\n" + strings.Repeat("Introduction.\n\n", 1200) + code + "\n" + math + "\n# End\nDone.")
	if len(parts) < 3 {
		t.Fatal("not split")
	}
	for _, block := range []string{strings.TrimSpace(code), strings.TrimSpace(math)} {
		found := 0
		for _, p := range parts {
			if strings.Contains(p.Content, block) {
				found++
			}
		}
		if found != 1 {
			t.Fatal("code/math block split or lost")
		}
	}
	p := lessonParts("```\n" + strings.Repeat("x", 71000) + "\n```")
	if len(p) != 1 || p[0].Available {
		t.Fatal("oversized code silently accepted")
	}
}
func TestLessonAuthorizationAndSource(t *testing.T) {
	a, c, _ := listeningApp(t)
	for _, route := range []string{"listen", "listen?path=tensor.md", "listen/audio/" + strings.Repeat("a", 64)} {
		if w := request(a, "GET", "/portal-api/"+route, "", nil, ""); w.Code != 401 {
			t.Fatal("unauthorized", route)
		}
	}
	a.key = "test"
	a.listening.tts = "http://unused.test"
	if w := request(a, "POST", "/portal-api/listen", lessonInput(t, a, c), c, "https://evil.test"); w.Code != 403 {
		t.Fatal("CSRF accepted")
	}
	for _, p := range []string{"../secret.md", ".obsidian/config.md"} {
		if w := request(a, "GET", "/portal-api/listen?path="+url.QueryEscape(p), "", c, ""); w.Code != 404 {
			t.Fatal("path accepted")
		}
	}
	if w := request(a, "POST", "/portal-api/listen", `{"path":"tensor.md","source":"stale","part":0}`, c, a.origin); w.Code != 409 {
		t.Fatal("stale note accepted")
	}
}
func TestLessonLifecycleCacheAndRange(t *testing.T) {
	a, c, _ := listeningApp(t)
	a.listening.mailEnabled = true
	a.key = "private-key"
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var b map[string]any
		json.NewDecoder(r.Body).Decode(&b)
		if r.URL.Path != "/v1/responses" || r.Header.Get("Authorization") != "Bearer private-key" || b["store"] != false || !strings.Contains(b["instructions"].(string), "张量形状") {
			t.Error("bad lecture request")
		}
		jsonOut(w, 200, map[string]any{"output_text": "先看输入矩阵。这里有八个词元，每个词元用四千零九十六个数表示。"})
	}))
	defer up.Close()
	a.upstream = up.URL
	voice := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			t.Error("upstream key leaked to voice")
		}
		var b map[string]string
		json.NewDecoder(r.Body).Decode(&b)
		if !strings.Contains(b["text"], "输入矩阵") {
			t.Error("missing script")
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.Write([]byte("ID3" + strings.Repeat("a", 2000)))
	}))
	defer voice.Close()
	a.listening.tts = voice.URL
	body := lessonInput(t, a, c)
	w := request(a, "POST", "/portal-api/listen", body, c, a.origin)
	if w.Code != 202 {
		t.Fatal(w.Body.String())
	}
	var l lesson
	json.Unmarshal(w.Body.Bytes(), &l)
	awaitLesson(t, a, l.ID, "ready")
	w = request(a, "POST", "/portal-api/listen", body, c, a.origin)
	if w.Code != 200 || calls.Load() != 1 {
		t.Fatal("cache not reused")
	}
	mail, err := claimLessonMail(a.db, time.Now().Unix())
	if err != nil || mail == nil || mail.Lesson != l.ID {
		t.Fatal("completion notification missing", err)
	}
	if next, err := claimLessonMail(a.db, time.Now().Unix()); err != nil || next != nil {
		t.Fatal("cached lesson queued another email", err)
	}
	r := httptest.NewRequest("GET", "/portal-api/listen/audio/"+l.ID, nil)
	r.AddCookie(c)
	r.Header.Set("Range", "bytes=0-99")
	w = httptest.NewRecorder()
	a.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.Len() != 100 || w.Header().Get("Content-Type") != "audio/mpeg" || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("range/private audio failed", w.Code, w.Header())
	}
	// Wait for the worker's final cleanup before asking to delete.
	for i := 0; i < 100; i++ {
		a.listening.mu.Lock()
		active := a.listening.active
		a.listening.mu.Unlock()
		if active == "" {
			break
		}
		time.Sleep(time.Millisecond)
	}
	w = request(a, "DELETE", "/portal-api/listen", `{"id":"`+l.ID+`"}`, c, a.origin)
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	if w = request(a, "GET", "/portal-api/listen/audio/"+l.ID, "", c, ""); w.Code != 404 {
		t.Fatal("deleted audio remains")
	}
}
func TestLessonFailureRetryAndCancel(t *testing.T) {
	a, c, _ := listeningApp(t)
	a.listening.mailEnabled = true
	a.key = "test"
	var calls atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		jsonOut(w, 200, map[string]any{"output_text": "中文讲稿。"})
	}))
	defer up.Close()
	a.upstream = up.URL
	voice := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(503) }))
	defer voice.Close()
	a.listening.tts = voice.URL
	body := lessonInput(t, a, c)
	w := request(a, "POST", "/portal-api/listen", body, c, a.origin)
	var l lesson
	json.Unmarshal(w.Body.Bytes(), &l)
	failed := awaitLesson(t, a, l.ID, "failed")
	if failed.Script != "中文讲稿。" {
		t.Fatal("script lost after TTS failure")
	}
	if mail, err := claimLessonMail(a.db, time.Now().Unix()); err != nil || mail != nil {
		t.Fatal("failed audio notified", err)
	}
	for i := 0; i < 100; i++ {
		a.listening.mu.Lock()
		active := a.listening.active
		a.listening.mu.Unlock()
		if active == "" {
			break
		}
		time.Sleep(time.Millisecond)
	}
	started := make(chan struct{}, 1)
	waitVoice := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Drain request so the HTTP server can observe the client's disconnect.
		var body any
		json.NewDecoder(r.Body).Decode(&body)
		started <- struct{}{}
		<-r.Context().Done()
	}))
	defer waitVoice.Close()
	a.listening.tts = waitVoice.URL
	request(a, "POST", "/portal-api/listen", body, c, a.origin)
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("retry did not start")
	}
	if calls.Load() != 1 {
		t.Fatal("retry charged AI again")
	}
	request(a, "DELETE", "/portal-api/listen", `{"id":"`+l.ID+`"}`, c, a.origin)
	failed = awaitLesson(t, a, l.ID, "failed")
	if !strings.Contains(failed.Error, "取消") {
		t.Fatal("cancel not recorded")
	}
}

func TestLessonRejectsIncompleteOrOversizedScript(t *testing.T) {
	for _, result := range []map[string]any{{"output_text": strings.Repeat("字", 3501)}, {"output_text": "未完成", "status": "incomplete"}, {"output_text": "```python\nprint(1)\n```"}} {
		t.Run(fmt.Sprint(result["status"], len(fmt.Sprint(result["output_text"]))), func(t *testing.T) {
			a, c, _ := listeningApp(t)
			a.key = "test"
			a.listening.tts = "http://unused.test"
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { jsonOut(w, 200, result) }))
			defer upstream.Close()
			a.upstream = upstream.URL
			w := request(a, "POST", "/portal-api/listen", lessonInput(t, a, c), c, a.origin)
			var l lesson
			json.Unmarshal(w.Body.Bytes(), &l)
			failed := awaitLesson(t, a, l.ID, "failed")
			if failed.Script != "" {
				t.Fatal("invalid script retained")
			}
		})
	}
}
