package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var claudeAction = regexp.MustCompile(`^/(sessions/[a-f0-9-]{36}/(start|rename|archive)|terminals/[a-f0-9-]{36}/(input|resize|stop))$`)
var claudeFiles = regexp.MustCompile(`^/projects/[a-f0-9-]{36}/(files|download|archive)$`)

var claudeContext = regexp.MustCompile(`^/sessions/[a-f0-9-]{36}/context$`)
var claudeOutput = regexp.MustCompile(`^/terminals/[a-f0-9-]{36}/output$`)

func claudeAllowed(method, path string) bool {
	if (method == "GET" || method == "HEAD") && claudeFiles.MatchString(path) {
		return true
	}
	if method == "GET" {
		return path == "/status" || path == "/projects" || path == "/sessions" || claudeOutput.MatchString(path) || claudeContext.MatchString(path)
	}
	if method == "POST" {
		return path == "/projects" || path == "/sessions" || path == "/auth/login" || path == "/auth/logout" || path == "/auth/refresh" || claudeAction.MatchString(path)
	}
	return false
}

// Browser-only gateway: portal session on every request; no agent credentials,
// public worker port, arbitrary upstream URL, or websocket surviving logout.
func (a *app) claudeAPI(w http.ResponseWriter, r *http.Request) {
	path := strings.TrimPrefix(r.URL.Path, "/portal-api/claude")
	if isClaudeSocket(r) {
		a.claudeSocket(w, r, path, nil)
		return
	}
	if !claudeAllowed(r.Method, path) {
		fail(w, 404, "接口不存在")
		return
	}
	fileRoute := claudeFiles.MatchString(path)
	binary := fileRoute && !strings.HasSuffix(path, "/files")
	targetEnv := "CLAUDE_RUNTIME_URL"
	if fileRoute {
		targetEnv = "CLAUDE_FILES_URL"
	} else if claudeContext.MatchString(path) {
		targetEnv = "CLAUDE_CONTEXT_URL"
	}
	target, err := url.Parse(os.Getenv(targetEnv))
	key := os.Getenv("CLAUDE_GATEWAY_KEY")
	if err != nil || target == nil || target.Scheme != "http" || target.Host == "" || target.User != nil || len(key) < 32 {
		fail(w, 503, "Claude 执行环境尚未配置")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 65536))
	if err != nil {
		fail(w, 413, "请求过大")
		return
	}
	target.Path = path
	target.RawPath = ""
	target.RawQuery = r.URL.RawQuery
	target.Fragment = ""
	timeout := 20 * time.Second
	if binary {
		timeout = 10 * time.Minute
		_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout))
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	upstream, err := http.NewRequestWithContext(ctx, r.Method, target.String(), bytes.NewReader(body))
	if err != nil {
		fail(w, 502, "Claude 执行环境不可用")
		return
	}
	signClaudeRequest(upstream, key, body)
	// Never forward browser cookies, Authorization, custom hosts or redirects.
	client := &http.Client{Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(upstream)
	if err != nil {
		fail(w, 502, "Claude 执行环境暂时离线，请稍后重试")
		return
	}
	defer response.Body.Close()
	if binary && response.StatusCode == http.StatusOK {
		length, err := strconv.ParseInt(response.Header.Get("Content-Length"), 10, 64)
		kind, params, parseErr := mime.ParseMediaType(response.Header.Get("Content-Disposition"))
		if err != nil || length < 0 || length > 512<<20 || parseErr != nil || kind != "attachment" || params["filename"] == "" || strings.ContainsAny(params["filename"], "\r\n/\\") || response.Header.Get("Content-Type") != "application/octet-stream" {
			fail(w, 502, "文件下载响应无效")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": params["filename"]}))
		w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "sandbox")
		w.WriteHeader(http.StatusOK)
		if r.Method != http.MethodHead {
			if _, err := io.CopyN(w, response.Body, length); err != nil {
				panic(http.ErrAbortHandler)
			}
		}
		return
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, (4<<20)+1))
	if err != nil || len(data) > 4<<20 || !strings.HasPrefix(response.Header.Get("Content-Type"), "application/json") || response.StatusCode >= 300 && response.StatusCode < 400 {
		fail(w, 502, "Claude 执行环境响应无效")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(response.StatusCode)
	w.Write(data)
}

func signClaudeRequest(upstream *http.Request, key string, body []byte) {
	stamp, nonce := fmt.Sprint(time.Now().UnixMilli()), token()
	mac := hmac.New(sha256.New, []byte(key))
	fmt.Fprintf(mac, "%s\n%s\n%s\n%s\n%s", stamp, nonce, upstream.Method, upstream.URL.RequestURI(), digest(string(body)))
	upstream.Header.Set("Content-Type", "application/json")
	upstream.Header.Set("X-Claude-Time", stamp)
	upstream.Header.Set("X-Claude-Nonce", nonce)
	upstream.Header.Set("X-Claude-Signature", hex.EncodeToString(mac.Sum(nil)))
}
