package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestClaudeGuestIsolation(t *testing.T) {
	const (
		ownerPath = "/portal-api/claude/shares"
		project   = "bbbbbbbb-1234-4567-89ab-0123456789ab"
		session   = "aaaaaaaa-1234-4567-89ab-0123456789ab"
		login     = "cccccccc-1234-4567-89ab-0123456789ab"
		pass      = "different-guest-password"
	)
	a := testApp(t)
	owner := loginCookie(t, a)
	worker := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Claude-Signature") == "" || r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" {
			t.Error("invalid gateway authentication")
		}
		switch r.URL.Path {
		case "/status":
			jsonOut(w, 200, map[string]any{"active": map[string]string{"id": login, "kind": "login"}, "auth": "private-account"})
		case "/sessions":
			if r.URL.RawQuery != "project="+project+"&offset=5&archived=0" {
				t.Error("wrong project query")
			}
			jsonOut(w, 200, map[string]any{"sessions": []map[string]string{{"id": session, "name": "shared-title", "project": project}}})
		case "/sessions/" + session + "/start":
			data, _ := io.ReadAll(r.Body)
			if r.Method != "POST" || string(data) != "{}" {
				t.Error("unexpected start body")
			}
			jsonOut(w, 409, map[string]string{"error": "busy"})
		case "/sessions/" + session + "/context", "/terminals/" + session + "/output":
			if r.Method != "GET" {
				t.Error("incorrect method")
			}
			jsonOut(w, 200, map[string]bool{"ok": true})
		default:
			t.Errorf("unexpected runtime path %s", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer worker.Close()
	t.Setenv("CLAUDE_RUNTIME_URL", worker.URL)
	t.Setenv("CLAUDE_CONTEXT_URL", worker.URL)
	t.Setenv("CLAUDE_GATEWAY_KEY", strings.Repeat("k", 32))
	check := func(want int, method, path, body string, c *http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		w := request(a, method, path, body, c, a.origin)
		if w.Code != want {
			t.Fatalf("%s %s: got %d, want %d", method, path, w.Code, want)
		}
		return w
	}
	create := func(id, pwd string, hours int, control, confirmed bool) string {
		b, _ := json.Marshal(map[string]any{"session": id, "project": project, "offset": 5, "password": pwd, "control": control, "confirmed": confirmed, "hours": hours})
		return string(b)
	}
	req := create(session, pass, 24, false, false)
	check(401, "GET", ownerPath, "", nil)
	check(401, "POST", ownerPath, req, nil)
	check(400, "POST", ownerPath, create(session, pass, 24, true, false), owner)
	check(400, "POST", ownerPath, create(session, pass, 900, false, false), owner)
	check(400, "POST", ownerPath, create(session, "123", 24, false, false), owner)
	check(400, "POST", ownerPath, create(session, "test-password-over-twenty-characters", 24, false, false), owner)
	check(409, "POST", ownerPath, create(login, pass, 24, false, false), owner)
	invite := func(body string) (string, *url.URL) {
		t.Helper()
		var result struct{ ID, URL string }
		if json.Unmarshal(check(201, "POST", ownerPath, body, owner).Body.Bytes(), &result) != nil {
			t.Fatal("invalid invite")
		}
		u, err := url.Parse(result.URL)
		if err != nil || u.Scheme+"://"+u.Host != a.origin || u.Path != "/claude/s/"+result.ID+"/" || u.RawQuery != "" || len(u.Fragment) != 64 || strings.Contains(result.URL, pass) {
			t.Fatal("malformed link")
		}
		return result.ID, u
	}
	id, u := invite(req)
	id2, v := invite(create(session, pass, 1, true, true))
	list := check(200, "GET", ownerPath, "", owner).Body.String()
	if !strings.Contains(list, "shared-title") || strings.Contains(list, u.Fragment) || strings.Contains(list, pass) {
		t.Fatal("invalid management data")
	}
	gate := check(200, "GET", u.Path, "", owner)
	if strings.Contains(gate.Body.String(), "shared-title") || gate.Header().Get("Referrer-Policy") != "no-referrer" || gate.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("gate leaked metadata")
	}
	for _, endpoint := range []string{"api/info", "api/socket", "api/context", "api/output", "terminal.js", "terminal.css"} {
		check(401, "GET", u.Path+endpoint, "", owner)
	}
	loginBody := func(secret, pwd string) string { return `{"secret":"` + secret + `","password":"` + pwd + `"}` }
	join := u.Path + "api/join"
	good := loginBody(u.Fragment, pass)
	if request(a, "POST", join, good, nil, "https://evil.test").Code != 403 {
		t.Fatal("cross-origin join accepted")
	}
	check(403, "POST", join, loginBody(u.Fragment, "bad"), nil)
	check(403, "POST", join, loginBody(v.Fragment, pass), nil)
	access := func(link *url.URL) *http.Cookie {
		t.Helper()
		cookies := check(200, "POST", link.Path+"api/join", loginBody(link.Fragment, pass), nil).Result().Cookies()
		if len(cookies) != 1 || !cookies[0].Secure || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Name != "qz_claude_guest" || cookies[0].Path != link.Path {
			t.Fatal("unscoped guest cookie")
		}
		return cookies[0]
	}
	viewer, controller := access(u), access(v)
	check(401, "GET", v.Path+"api/info", "", viewer)
	check(401, "POST", ownerPath+"/"+id+"/revoke", "{}", controller)
	check(401, "GET", "/portal-api/claude/projects", "", controller)
	info := check(200, "GET", u.Path+"api/info", "", viewer).Body.String()
	if !strings.Contains(info, `"busy":true`) || !strings.Contains(info, `"control":false`) || strings.Contains(info, login) || strings.Contains(info, "private-account") || strings.Contains(info, project) {
		t.Fatal("unexpected public status")
	}
	for _, path := range []string{"api/projects", "api/auth/login", "api/sessions/" + login + "/context", "api/files", "api/../projects", "api/stop"} {
		check(404, "GET", v.Path+path, "", controller)
	}
	check(400, "GET", u.Path+"api/context?session="+login, "", viewer)
	check(400, "GET", u.Path+"api/output?cursor=1&cursor=9", "", viewer)
	check(200, "GET", u.Path+"api/context?probe=1", "", viewer)
	check(200, "GET", u.Path+"api/output?cursor=-1", "", viewer)
	check(403, "POST", u.Path+"api/start", "{}", viewer)
	check(409, "POST", v.Path+"api/start", `{"session":"`+login+`"}`, controller)
	check(200, "POST", v.Path+"api/leave", "{}", controller)
	check(401, "GET", v.Path+"api/info", "", controller)
	controller = access(v)
	check(200, "POST", ownerPath+"/"+id+"/revoke", "{}", owner)
	check(401, "GET", u.Path+"api/info", "", viewer)
	check(403, "POST", join, good, nil)
	check(200, "GET", v.Path+"api/info", "", controller)
	if _, err := a.db.Exec("UPDATE claude_shares SET expires=0 WHERE id=?", id2); err != nil {
		t.Fatal(err)
	}
	check(401, "GET", v.Path+"api/info", "", controller)
	check(403, "POST", v.Path+"api/join", loginBody(v.Fragment, pass), nil)
	if strings.Contains(check(200, "GET", ownerPath, "", owner).Body.String(), "shared-title") {
		t.Fatal("expired link listed")
	}
}

func TestClaudeGuestFrameAndLimit(t *testing.T) {
	for _, raw := range []string{`{"type":"resize"}`, `{"type":"input","data":"x"}`, `{"type":"ping","type":"input"}`, `{}`, `[]`, `not json`} {
		if viewerFrame([]byte(raw)) != nil {
			t.Fatal("unsafe frame")
		}
	}
	for _, raw := range []string{`{"type":"output-ack","frame":1,"cursor":5}`, `{"type":"input","Type":"ping","data":"ignored"}`} {
		clean := viewerFrame([]byte(raw))
		if clean == nil || strings.Contains(string(clean), "input") || strings.Contains(string(clean), "data") {
			t.Fatal("frame not normalized")
		}
	}
	a := testApp(t)
	for i := 1; i <= 31; i++ {
		want := 403
		if i > 30 {
			want = 429
		}
		if request(a, "POST", "/claude/s/"+strings.Repeat("a", 32)+"/api/join", "{}", nil, a.origin).Code != want {
			t.Fatal("invalid guest login rate limit")
		}
	}
	if loginCookie(t, a) == nil {
		t.Fatal("guest attempts affected owner")
	}
}
