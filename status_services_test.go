package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestStatusProbesConcurrentOrderedAndNoRedirectFalsePositive(t *testing.T) {
	var arrived atomic.Int32
	ready := make(chan struct{})
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/login" {
			t.Error("health probe followed login redirect")
			return
		}
		if arrived.Add(1) == 3 {
			close(ready)
		}
		select {
		case <-ready:
		case <-r.Context().Done():
			return
		}
		switch r.URL.Path {
		case "/redirect":
			http.Redirect(w, r, "/login", http.StatusFound)
		case "/bad":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			w.WriteHeader(http.StatusOK)
		}
	}))
	defer s.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	got := probeStatusServices(ctx, s.Client(), []statusTarget{{"good", s.URL}, {"redirect", s.URL + "/redirect"}, {"bad", s.URL + "/bad"}})
	if ctx.Err() != nil || len(got) != 3 || !got[0].OK || got[1].OK || got[2].OK || got[1].Name != "redirect" {
		t.Fatal(got, ctx.Err())
	}
	cancel()
	if cancelled := probeStatusServices(ctx, s.Client(), []statusTarget{{"cancelled", s.URL}}); cancelled[0].OK {
		t.Fatal(cancelled)
	}
}

func TestStatusConfiguredModulesHostMetricsAndPrivacy(t *testing.T) {
	a := testApp(t)
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health", "/healthz", "/quant/_stcore/health":
			w.WriteHeader(http.StatusOK)
		default:
			t.Errorf("unexpected health path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	a.upstream, a.quota = s.URL, s.URL
	for _, key := range []string{"CODEX_RELAY_URL", "CLAUDE_RUNTIME_URL", "ROOMS_URL", "QUANT_URL", "PORTAL_TTS_URL"} {
		t.Setenv(key, s.URL)
	}
	root := t.TempDir()
	t.Setenv("HOST_PROC", root)
	for name, body := range map[string]string{"stat": "cpu 1 2 3\ncpu0 1 2 3\ncpu1 1 2 3\n", "meminfo": "MemTotal: 2000 kB\nMemAvailable: 1000 kB\nSwapTotal: 500 kB\nSwapFree: 400 kB\n", "uptime": "3661.0 20.0", "loadavg": "0.1 0.2 0.3 1/20 99"} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if w := request(a, "GET", "/portal-api/status", "", nil, ""); w.Code != 401 {
		t.Fatal(w.Code)
	}
	w := request(a, "GET", "/portal-api/status", "", loginCookie(t, a), "")
	var out struct {
		Services []statusService  `json:"services"`
		CPUCount int              `json:"cpuCount"`
		Memory   map[string]int64 `json:"memory"`
		Uptime   float64          `json:"uptimeSeconds"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &out) != nil {
		t.Fatal(w.Code, w.Body.String())
	}
	if len(out.Services) != 7 || out.CPUCount != 2 || out.Memory["SwapFree"] != 400*1024 || out.Uptime != 3661 {
		t.Fatal(out)
	}
	for _, check := range out.Services {
		if !check.OK {
			t.Fatal(check)
		}
	}
	t.Setenv("PORTAL_TTS_URL", "")
	if got := a.statusServiceChecks(context.Background()); len(got) != 6 {
		t.Fatal("unconfigured module advertised", got)
	}
}
