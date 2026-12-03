package main

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestObservatoryAuthenticationFiltersAndNoPasswords(t *testing.T) {
	a := testApp(t)
	if r := request(a, "GET", "/portal-api/security", "", nil, ""); r.Code != 401 {
		t.Fatal("records exposed without login")
	}
	c := loginCookie(t, a)
	request(a, "POST", "/portal-api/login", `{"password":"DO-NOT-RECORD-PASSWORD"}`, nil, a.origin)
	for i := 0; i < 55; i++ {
		_, e := a.db.Exec("INSERT INTO audit_events(at,kind,ip,route,method,status) VALUES(?,?,?,?,?,?)", time.Now().Unix(), "visit", "203.0.113.7", "/notes/", "GET", 200)
		if e != nil {
			t.Fatal(e)
		}
	}
	w := request(a, "GET", "/portal-api/security?ip=203.0.113.7&kind=visit", "", c, "")
	if w.Code != 200 {
		t.Fatal(w.Code)
	}
	var v struct {
		Records []auditRow `json:"records"`
		Next    int64      `json:"next"`
		Summary struct {
			Total int `json:"total"`
		} `json:"summary"`
	}
	json.Unmarshal(w.Body.Bytes(), &v)
	if len(v.Records) != 50 || v.Next == 0 || v.Summary.Total != 55 {
		t.Fatal("filter or pagination failed", len(v.Records), v.Summary.Total)
	}
	w = request(a, "GET", "/portal-api/security?ip=203.0.113.7&kind=visit&before="+strconv.FormatInt(v.Next, 10), "", c, "")
	if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil || len(v.Records) != 5 || v.Next != 0 || v.Summary.Total != 55 {
		t.Fatal("second page lost records or changed summary")
	}
	w = request(a, "GET", "/portal-api/security?kind=login_failed", "", c, "")
	if strings.Contains(w.Body.String(), "DO-NOT-RECORD") || !strings.Contains(w.Body.String(), `"failed":1`) {
		t.Fatal("login outcome not safely recorded")
	}
	if request(a, "GET", "/portal-api/security?ip=invalid'", "", c, "").Code != 400 {
		t.Fatal("invalid filter accepted")
	}
	w = request(a, "GET", "/portal-api/security?kind=attack", "", c, "")
	if !strings.Contains(w.Body.String(), `"total":0`) {
		t.Fatal("ordinary login failures mislabeled attacks")
	}
}

func TestObservatoryCombinedFiltersAndBreakdownConsistency(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	now := time.Now().Unix()
	events := []struct {
		at                      int64
		kind, ip, route, method string
		status                  int
	}{
		{now - 100, "visit", "203.0.113.1", "/notes/", "GET", 200},
		{now - 90, "request_rejected", "203.0.113.1", "/notes/", "POST", 403},
		{now - 80, "probe", "203.0.113.1", "sensitive-path-probe", "GET", 404},
		{now - 70, "login_failed", "203.0.113.1", "", "", 0},
		{now - 60, "login_success", "203.0.113.1", "", "", 0},
		{now - 50, "request_rejected", "203.0.113.2", "/notes/", "GET", 503},
		{now - 49, "visit", "203.0.113.2", "/notes/", "GET", 200},
	}
	for _, v := range events {
		if _, err := a.db.Exec("INSERT INTO audit_events(at,kind,ip,route,method,status) VALUES(?,?,?,?,?,?)", v.at, v.kind, v.ip, v.route, v.method, v.status); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := a.db.Exec("INSERT INTO login_bans(ip,expires) VALUES(?,?)", "203.0.113.1", now+300); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		query string
		total int
	}{
		{"ip=203.0.113.1", 5}, {"ip=::ffff:203.0.113.1", 5}, {"banned=active", 5},
		{"route=%2Fnotes%2F&method=POST&status=4xx&banned=active", 1},
		{"route=%2Fnotes%2F&method=GET&status=200", 2},
		{"status=5xx", 1},
		{"ip=203.0.113.1&exclude_ip=203.0.113.1", 0},
		{"route=%2Fnotes%2F&exclude_ip=203.0.113.2,::ffff:203.0.113.1", 0}, {"ip=203.0.113.1&status=none", 2},
		{"ip=203.0.113.1&route=(auth)", 2},
		{"ip=203.0.113.1&kind=login_success", 1},
		{"ip=203.0.113.1&kind=attack", 1},
		{"ip=203.0.113.1&from=" + strconv.FormatInt(now-95, 10) + "&to=" + strconv.FormatInt(now-75, 10), 2},
		{"route=%27%20OR%201%3D1--", 0},
	} {
		w := request(a, "GET", "/portal-api/security?"+tc.query, "", c, "")
		if w.Code != 200 {
			t.Fatalf("%s: %d %s", tc.query, w.Code, w.Body.String())
		}
		var v struct {
			Summary struct {
				Total int `json:"total"`
			} `json:"summary"`
			Records    []auditRow `json:"records"`
			Breakdowns struct {
				Timeline []auditBucket `json:"timeline"`
				Kinds    []auditCount  `json:"kind"`
			} `json:"breakdowns"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &v); err != nil {
			t.Fatal(err)
		}
		sum, kinds := 0, 0
		for _, b := range v.Breakdowns.Timeline {
			sum += b.Total
		}
		for _, b := range v.Breakdowns.Kinds {
			kinds += b.Count
		}
		if v.Summary.Total != tc.total || len(v.Records) != tc.total || sum != tc.total || kinds != tc.total {
			t.Fatalf("inconsistent filtered records/statistics for %s: %+v", tc.query, v)
		}
	}
	for _, q := range []string{"exclude_ip=invalid", "exclude_ip=" + strings.Repeat("203.0.113.1,", 20) + "203.0.113.1", "status=999", "status=200%27", "method=INVALID", "from=invalid&to=10", "from=10", "from=20&to=10", "from=1&to=3000000", "banned=invalid", "snapshot=abc", "snapshot=-1", "route=" + strings.Repeat("a", 161)} {
		if w := request(a, "GET", "/portal-api/security?"+q, "", c, ""); w.Code != 400 {
			t.Fatalf("accepted invalid filter %s: %d", q, w.Code)
		}
	}
}

func TestObservatoryPaginationSnapshotExcludesNewArrivals(t *testing.T) {
	a := testApp(t)
	c := loginCookie(t, a)
	now := time.Now().Unix()
	for i := 0; i < 55; i++ {
		a.db.Exec("INSERT INTO audit_events(at,kind,ip,route,method,status) VALUES(?,?,?,?,?,?)", now-60, "visit", "203.0.113.9", "/chat/", "GET", 200)
	}
	var first struct {
		Next     int64            `json:"next"`
		Snapshot int64            `json:"snapshot"`
		Range    map[string]int64 `json:"range"`
	}
	w := request(a, "GET", "/portal-api/security?ip=203.0.113.9", "", c, "")
	json.Unmarshal(w.Body.Bytes(), &first)
	// A late collector entry has an old timestamp but a new ingestion ID.
	a.db.Exec("INSERT INTO audit_events(at,kind,ip) VALUES(?,?,?)", now-70, "visit", "203.0.113.9")
	q := "/portal-api/security?ip=203.0.113.9&before=" + strconv.FormatInt(first.Next, 10) + "&snapshot=" + strconv.FormatInt(first.Snapshot, 10) + "&from=" + strconv.FormatInt(first.Range["from"], 10) + "&to=" + strconv.FormatInt(first.Range["to"], 10)
	w = request(a, "GET", q, "", c, "")
	var next struct {
		Records []auditRow `json:"records"`
		Summary struct {
			Total int `json:"total"`
		} `json:"summary"`
	}
	json.Unmarshal(w.Body.Bytes(), &next)
	if w.Code != 200 || len(next.Records) != 5 || next.Summary.Total != 55 {
		t.Fatalf("pagination changed snapshot: %d %s", w.Code, w.Body.String())
	}
}
