package main

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLinkReport(t *testing.T) {
	a := testApp(t)
	root := t.TempDir()
	t.Setenv("PORTAL_LINK_DIR", root)
	const path = "/portal-api/status/vpn/health"
	c := loginCookie(t, a)
	run := func(query string, cookie *http.Cookie) (int, string) {
		r := request(a, "GET", path+query, "", cookie, "")
		return r.Code, r.Body.String()
	}
	if code, _ := run("", nil); code != 401 {
		t.Fatal(code)
	}
	if code, _ := run("?range=..%2Fsecret", c); code != 400 {
		t.Fatal(code)
	}
	if code, body := run("", c); code != 200 || !strings.Contains(body, "unavailable") {
		t.Fatal(code, body)
	}
	sample := `{"at":180,"clientAt":130,"hostAt":150,"width":60,"live":{"pps":1},"bins":[{"at":120,"metrics":{"pps":23},"checks":{"client_tls443":[1,2,350]}}]}`
	for _, test := range []struct {
		body string
		code int
	}{
		{sample, 200},
		{strings.Replace(sample, `"checks":`, `"peaks":{"client_tls443":350},"checks":`, 1), 200},
		{strings.Replace(sample, `"checks":`, `"peaks":{"client_tls443":351},"checks":`, 1), 503},
		{strings.Replace(sample, `"checks":`, `"peaks":{"token":37},"checks":`, 1), 503},
		{strings.Replace(sample, "client_tls443", "password", 1), 503},
		{strings.Replace(sample, "pps", "token", 1), 503},
		{strings.Replace(sample, "[1,2,350]", "[3,2,350]", 1), 503},
		{strings.Replace(sample, "[1,2,350]", "[]", 1), 503},
		{strings.Replace(sample, "60,", "900,", 1), 503},
		{"{}", 503},
	} {
		if err := os.WriteFile(filepath.Join(root, "1h.json"), []byte(test.body), 0600); err != nil {
			t.Fatal(err)
		}
		code, b := run("?range=1h", c)
		if code != test.code || strings.Contains(b, "password") || strings.Contains(b, "token") || code == 200 && !strings.Contains(b, `"stale":true`) {
			t.Fatal(code, b)
		}
	}
}

func TestOriginFields(t *testing.T) {
	a := testApp(t)
	root := t.TempDir()
	t.Setenv("PORTAL_LINK_DIR", root)
	c := loginCookie(t, a)
	for _, site := range []string{"SIN19", "private.example", "SIN123456"} {
		body := `{"at":180,"width":60,"live":{},"bins":[{"at":120,"metrics":{},"checks":{}}],"origin":{"tunnel":{"count":1,"sampled":1,"sites":["` + site + `"],"events":0,"rx":10,"tx":0,"extra":"excluded"}}}`
		if err := os.WriteFile(filepath.Join(root, "1h.json"), []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		r := request(a, "GET", "/portal-api/status/vpn/health", "", c, "")
		if r.Code != 200 || strings.Contains(r.Body.String(), "excluded") || strings.Contains(r.Body.String(), site) != (site == "SIN19") {
			t.Fatal(r.Body.String())
		}
	}
}
