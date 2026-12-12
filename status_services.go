package main

import (
	"context"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

type statusTarget struct{ name, url string }
type statusService struct {
	Name      string `json:"name"`
	OK        bool   `json:"ok"`
	LatencyMS int64  `json:"latencyMs"`
	Message   string `json:"message,omitempty"`
}

// Probe only internal health endpoints, never model generation or account APIs.
// Optional modules appear only when configured. The relay covers Codex and agy.
func (a *app) statusServiceChecks(ctx context.Context) []statusService {
	targets := []statusTarget{{"Sub2API", strings.TrimRight(a.upstream, "/") + "/health"}, {"额度服务", strings.TrimRight(a.quota, "/") + "/health"}}
	for _, v := range []struct{ name, env, path string }{
		{"Codex / agy 遥控服务", "CODEX_RELAY_URL", "/healthz"},
		{"Claude 执行器", "CLAUDE_RUNTIME_URL", "/health"},
		{"协作房间", "ROOMS_URL", "/healthz"},
		{"量化工作台", "QUANT_URL", "/quant/_stcore/health"},
		{"笔记语音服务", "PORTAL_TTS_URL", "/health"},
	} {
		if base := os.Getenv(v.env); base != "" {
			targets = append(targets, statusTarget{v.name, strings.TrimRight(base, "/") + v.path})
		}
	}
	return probeStatusServices(ctx, a.client, targets)
}

func probeStatusServices(ctx context.Context, client *http.Client, targets []statusTarget) []statusService {
	results := make([]statusService, len(targets))
	var wg sync.WaitGroup
	// Parallel, individually bounded checks keep an offline module from adding
	// four seconds for every service. Do not count redirected login pages as healthy.
	probe := *client
	probe.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	for i, target := range targets {
		wg.Add(1)
		go func(i int, target statusTarget) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			start := time.Now()
			result := statusService{Name: target.name, Message: "健康检查失败"}
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.url, nil)
			if err == nil {
				resp, err := probe.Do(req)
				if resp != nil {
					resp.Body.Close()
				}
				result.OK = err == nil && resp.StatusCode == http.StatusOK
			}
			if ctx.Err() != nil {
				result.Message = "健康检查超时或已取消"
			}
			if result.OK {
				result.Message = ""
			}
			result.LatencyMS = time.Since(start).Milliseconds()
			results[i] = result
		}(i, target)
	}
	wg.Wait()
	return results
}
