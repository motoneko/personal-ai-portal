package main

import (
	"context"
	_ "embed"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"regexp"
	"strings"
	"time"
)

//go:embed web/vpn-probe.ps1
var vpnProbe string

var vpnID = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
var vpnNonce = regexp.MustCompile("^[a-f0-9]{24}$")

func (a *app) vpnStatus(w http.ResponseWriter, r *http.Request) {
	v4, _ := netip.ParseAddr(os.Getenv("PORTAL_VPN_IPV4"))
	v6, _ := netip.ParseAddr(os.Getenv("PORTAL_VPN_IPV6"))
	const base = "/portal-api/status/vpn"
	path, method := "/connections", "GET"
	switch {
	case r.Method == "GET" && r.URL.Path == base+"/echo":
		nonce := r.URL.Query().Get("nonce")
		if !vpnNonce.MatchString(nonce) {
			fail(w, 400, "探测请求无效")
			return
		}
		src, _ := netip.ParseAddr(a.clientIP(r))
		via := src.IsValid() && (src == v4 || src == v6)
		jsonOut(w, 200, map[string]any{"nonce": nonce, "via": via})
		return
	case r.Method == "GET" && r.URL.Path == base+"/probe.ps1":
		if !v4.Is4() {
			fail(w, 503, "尚未配置 UDP 探测目标")
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", "attachment; filename=qizhan-vpn-probe.ps1")
		io.WriteString(w, strings.ReplaceAll(vpnProbe, "__VPN_IPV4__", v4.String()))
		return
	case r.Method == "GET" && r.URL.Path == base:
	case r.Method == "POST" && r.URL.Path == base+"/close":
		var req struct {
			ID string `json:"id"`
		}
		if !decode(w, r, &req) {
			return
		}
		if !vpnID.MatchString(req.ID) {
			fail(w, 400, "连接标识无效")
			return
		}
		method, path = "DELETE", path+"/"+req.ID
	default:
		fail(w, 405, "不支持的操作")
		return
	}
	// Never forward session headers or expose a general proxy controller.
	client := http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{
		DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", env("PORTAL_VPN_SOCKET", "/run/qizhan-vpn/connections.sock"))
		},
	}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	req, _ := http.NewRequestWithContext(r.Context(), method, "http://local"+path, nil)
	resp, err := client.Do(req)
	if err != nil {
		fail(w, 503, "VPN 采集服务尚未连接")
		return
	}
	defer resp.Body.Close()
	if method == "DELETE" {
		if resp.StatusCode == 204 {
			jsonOut(w, 200, map[string]bool{"ok": true})
			return
		}
		if resp.StatusCode == 404 {
			fail(w, 409, "连接已结束，请刷新列表")
			return
		}
	} else if resp.StatusCode == 200 {
		b, e := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		if e == nil && json.Valid(b) {
			w.Header().Set("Content-Type", "application/json")
			w.Write(b)
			return
		}
	}
	fail(w, 503, "暂时无法访问 VPN 连接服务")
}
