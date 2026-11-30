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
