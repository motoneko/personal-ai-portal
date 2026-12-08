package main

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestGuardRecoveryPreviewBindingAndStats(t *testing.T) {
	a := testApp(t)
	now := time.Now().Unix()
	for _, route := range []string{"/portal-api/security/guard", "/portal-api/security/guard/review"} {
		if w := request(a, "GET", route, "", nil, ""); w.Code != 401 {
			t.Fatal("private security leak", w.Code)
		}
	}
	res, e := a.db.Exec("INSERT INTO guard_incidents(ip,scope,reason,started,expires,evidence) VALUES('8.8.8.8','web','repeated-sensitive-probe',?,?, '{}')", now, now+3600)
	if e != nil {
		t.Fatal(e)
	}
	id, _ := res.LastInsertId()
	raw := "guard." + token()
	a.db.Exec("INSERT INTO guard_tokens VALUES(?,?,?)", digest(raw), id, now+86400)
	body, _ := json.Marshal(map[string]string{"token": raw})
	for _, method := range []string{"GET", "POST"} {
		origin := a.origin
		if method == "GET" {
			origin = ""
		}
		w := request(a, method, "/portal-api/guard-recovery/inspect", string(body), nil, origin)
		if method == "POST" && w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	var pending int
	a.db.QueryRow("SELECT pending FROM guard_incidents WHERE id=?", id).Scan(&pending)
	if pending != 0 {
		t.Fatal("preview redeemed token")
	}
	if w := request(a, "POST", "/portal-api/guard-recovery/redeem", string(body), nil, "https://foreign.test"); w.Code != 403 {
		t.Fatal("CSRF accepted")
	}
	for range 2 {
		w := request(a, "POST", "/portal-api/guard-recovery/redeem", string(body), nil, a.origin)
		if w.Code != 200 || !strings.Contains(w.Body.String(), `"status":"pending"`) {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	c := loginCookie(t, a)
	w := request(a, "GET", "/portal-api/security/guard?days=7", "", c, "")
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"falsePositives":1`) || strings.Contains(w.Body.String(), raw) {
		t.Fatal(w.Code, w.Body.String())
	}
	a.db.Exec("UPDATE guard_tokens SET expires=?", now-1)
	if w := request(a, "POST", "/portal-api/guard-recovery/inspect", string(body), nil, a.origin); w.Code != 410 {
		t.Fatal("expired accepted")
	}
}
