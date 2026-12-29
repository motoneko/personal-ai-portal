package main

import (
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"html"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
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
	targetFrame := r.Method == "GET" && r.URL.Path == base+"/target"
	switch {
	case r.Method == "GET" && r.URL.Path == base+"/health":
		vpnHealth(w, r)
		return
	case targetFrame:
		if !vpnID.MatchString(r.URL.Query().Get("id")) {
			fail(w, 400, "连接标识无效")
			return
		}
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
			if targetFrame {
				a.vpnTarget(w, r.URL.Query().Get("id"), b)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Write(b)
			return
		}
	}
	fail(w, 503, "暂时无法访问 VPN 连接服务")
}

//go:embed web/vpn-target.js
var vpnTargetScript string

var vpnHTTPSHost = regexp.MustCompile("^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$")

// Derive the one permitted destination from a current flow. The portal never
// dials it, and the opaque frame has no access to the portal or device cookies.
func (a *app) vpnTarget(w http.ResponseWriter, id string, snapshot []byte) {
	var data struct {
		Rows []struct {
			ID, Target, IP string
			Port           int
		}
	}
	if json.Unmarshal(snapshot, &data) != nil {
		fail(w, 503, "暂时无法读取连接")
		return
	}
	for _, row := range data.Rows {
		if row.ID != id {
			continue
		}
		host := row.Target
		ip, err := netip.ParseAddr(row.IP)
		if row.Port != 443 || len(host) > 253 || !vpnHTTPSHost.MatchString(host) ||
			!readerAllowed(&url.URL{Scheme: "https", Host: host}, a.origin) ||
			strings.HasSuffix(host, ".lan") || strings.HasSuffix(host, ".home.arpa") ||
			row.IP != "" && (err != nil || !readerPublic(ip)) {
			fail(w, 400, "仅支持已识别的外部 HTTPS 域名")
			return
		}
		sum := sha256.Sum256([]byte(vpnTargetScript))
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "sandbox allow-scripts; default-src 'none'; script-src 'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'; connect-src https://"+host+"; base-uri 'none'; form-action 'none'; frame-ancestors 'self'")
		io.WriteString(w, "<!doctype html><meta charset=utf-8><body data-origin=\""+html.EscapeString(a.origin)+"\" data-host=\""+host+"\"><script>"+vpnTargetScript+"</script>")
		return
	}
	fail(w, 409, "连接已结束")
}
