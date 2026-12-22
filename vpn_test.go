package main

import (
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"testing"
)

func TestVPNGate(t *testing.T) {
	a := testApp(t)
	t.Setenv("PORTAL_VPN_IPV4", "192.0.2.1")
	path := filepath.Join(t.TempDir(), "api.sock")
	t.Setenv("PORTAL_VPN_SOCKET", path)
	l, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	const id = "00000000-0000-4000-8000-000000000001"
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("credentials forwarded")
		}
		switch {
		case r.Method == "GET" && r.URL.Path == "/connections":
			io.WriteString(w, `{"rows":[{"id":"`+id+`","target":"docs.example","port":443}]}`)
		case r.Method == "DELETE" && r.URL.Path == "/connections/"+id:
			w.WriteHeader(204)
		default:
			t.Error("unexpected internal operation")
			w.WriteHeader(500)
		}
	})}
	go server.Serve(l)
	defer server.Close()
	c := loginCookie(t, a)
	const pathBase = "/portal-api/status/vpn"
	for _, endpoint := range []string{"", "/echo", "/probe.ps1", "/target?id=" + id} {
		if r := request(a, "GET", pathBase+endpoint, "", nil, ""); r.Code != 401 {
			t.Fatal("anonymous VPN access", r.Code)
		}
	}
	body := `{"id":"` + id + `"}`
	for _, test := range []struct {
		method, path, body, origin string
		code                       int
	}{
		{"GET", "", "", a.origin, 200},
		{"POST", "/close", body, "https://other.example", 403},
		{"POST", "/close", `{"id":"../configs"}`, a.origin, 400},
		{"POST", "/close", `{"id":""}`, a.origin, 400},
		{"DELETE", "", "", a.origin, 405},
		{"GET", "/configs", "", a.origin, 405},
		{"POST", "/close", body, a.origin, 200},
		{"GET", "/target", "", a.origin, 400},
		{"GET", "/target?id=" + id, "", a.origin, 200},
		{"GET", "/target?id=" + id[:35] + "2", "", a.origin, 409},
		{"GET", "/echo?nonce=bad", "", a.origin, 400},
		{"GET", "/probe.ps1", "", a.origin, 200},
	} {
		resp := request(a, test.method, pathBase+test.path, test.body, c, test.origin)
		if resp.Code != test.code {
			t.Fatalf("%s: %d", test.path, resp.Code)
		}
	}
	nonce := strings.Repeat("a", 24)
	echo := pathBase + "/echo?nonce=" + nonce
	if !strings.Contains(request(a, "GET", echo, "", c, "").Body.String(), `"via":true`) {
		t.Fatal("missed matching egress")
	}
	t.Setenv("PORTAL_VPN_IPV4", "198.51.100.11")
	a.trustedProxies = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")}
	if !strings.Contains(request(a, "GET", echo, "", c, "").Body.String(), `"via":false`) {
		t.Fatal("assumed wrong egress")
	}
	server.Close()
	if request(a, "GET", pathBase, "", c, "").Code != 503 {
		t.Fatal("missing collector should not report zero connections")
	}
}

func TestVPNBrowserTarget(t *testing.T) {
	a := testApp(t)
	for _, tc := range []struct {
		target, ip string
		port, code int
	}{
		{"docs.example", "", 443, 200},
		{"docs.example", "127.0.0.1", 443, 400},
		{"docs.example", "", 8080, 400},
		{"docs.example", "10.0.0.1", 443, 400},
		{"portal.test", "", 443, 400},
		{"router.local", "", 443, 400},
		{"foo.internal", "", 443, 400},
		{"localhost", "", 443, 400},
		{"127.0.0.1", "", 443, 400},
		{"0x7f.0x1", "", 443, 400},
		{"a.b; connect-src *", "", 443, 400},
		{"docs.example/track", "", 443, 400},
		{"docs.example#secret", "", 443, 400},
		{"user@docs.example", "", 443, 400},
	} {
		w := httptest.NewRecorder()
		snapshot, _ := json.Marshal(map[string]any{"rows": []map[string]any{{"id": "test", "target": tc.target, "ip": tc.ip, "port": tc.port}}})
		a.vpnTarget(w, "test", snapshot)
		if w.Code != tc.code {
			t.Fatal(tc, w.Code)
		}
		if w.Code == 200 {
			csp := w.Header().Get("Content-Security-Policy")
			if !strings.Contains(csp, "sandbox allow-scripts; default-src 'none';") || !strings.Contains(csp, "connect-src https://docs.example;") || !strings.Contains(csp, "frame-ancestors 'self'") || w.Header().Get("Referrer-Policy") != "no-referrer" {
				t.Fatal(csp)
			}
		}
	}
}
