package main

import (
	"database/sql"
	_ "embed"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

//go:embed security_guard.sql
var guardSchema string

type guardIncident struct {
	ID       int64           `json:"id"`
	IP       string          `json:"ip"`
	Scope    string          `json:"scope"`
	Reason   string          `json:"reason"`
	Started  int64           `json:"started"`
	Expires  int64           `json:"expires"`
	Evidence json.RawMessage `json:"evidence"`
	Review   string          `json:"review"`
	Released int64           `json:"released"`
	Pending  bool            `json:"pending"`
	Applied  bool            `json:"applied"`
	Mailed   int64           `json:"mailed"`
	Location *auditLocation  `json:"location,omitempty"`
	Token    string          `json:"token,omitempty"`
}

const guardSelect = `SELECT id,ip,scope,reason,started,expires,evidence,review,released,pending,applied,mailed FROM guard_incidents `

func guardRows(db *sql.DB, where string, args ...any) ([]guardIncident, error) {
	rows, err := db.Query(guardSelect+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []guardIncident{}
	for rows.Next() {
		var v guardIncident
		var raw string
		if err = rows.Scan(&v.ID, &v.IP, &v.Scope, &v.Reason, &v.Started, &v.Expires, &raw, &v.Review, &v.Released, &v.Pending, &v.Applied, &v.Mailed); err != nil {
			return nil, err
		}
		v.Evidence = json.RawMessage(raw)
		v.Location = geoLookup(v.IP)
		out = append(out, v)
	}
	return out, rows.Err()
}
func (a *app) guardAPI(w http.ResponseWriter, r *http.Request) {
	now := time.Now().Unix()
	if r.URL.Path == "/portal-api/security/guard/review" && r.Method == "POST" {
		var in struct {
			ID     int64  `json:"id"`
			Review string `json:"review"`
		}
		r.Body = http.MaxBytesReader(w, r.Body, 2048)
		if !decode(w, r, &in) {
			return
		}
		if in.ID < 1 || (in.Review != "false_positive" && in.Review != "administrative") {
			fail(w, 400, "请选择误封或管理解封")
			return
		}
		res, err := a.db.Exec("UPDATE guard_incidents SET review=?,reviewed=?,pending=1 WHERE id=? AND pending=0 AND review='unappealed'", in.Review, now, in.ID)
		if err != nil {
			fail(w, 503, "暂时无法提交")
			return
		}
		n, _ := res.RowsAffected()
		if n == 0 {
			fail(w, 409, "记录不存在或正在处理")
			return
		}
		jsonOut(w, 200, map[string]bool{"pending": true})
		return
	}
	if r.URL.Path != "/portal-api/security/guard" || r.Method != "GET" {
		fail(w, 405, "请求方式不支持")
		return
	}
	days, _ := strconv.Atoi(r.URL.Query().Get("days"))
	if days != 7 && days != 30 && days != 90 && days != 365 {
		days = 7
	}
	// Whole local calendar days, so durable daily counters and incident denominators align.
	end := (now+8*3600)/86400*86400 - 8*3600 + 86400
	from := end - int64(days)*86400
	var total, bans, ips, fp, falseBans, unappealed, active int
	err := a.db.QueryRow(`SELECT count(*),coalesce(sum(scope IN ('web','login')),0),count(DISTINCT ip),coalesce(sum(review='false_positive'),0),coalesce(sum(review='false_positive' AND scope IN ('web','login')),0),coalesce(sum(review='unappealed'),0),coalesce(sum(scope IN ('web','login') AND released=0 AND expires>?),0) FROM guard_incidents WHERE started>=? AND started<?`, now, from, end).Scan(&total, &bans, &ips, &fp, &falseBans, &unappealed, &active)
	if err != nil {
		fail(w, 503, "安全统计暂不可用")
		return
	}
	var blocked int64
	if err = a.db.QueryRow("SELECT coalesce(sum(count),0) FROM guard_daily WHERE day>=? AND day<? AND kind='blocked'", from, end).Scan(&blocked); err != nil {
		fail(w, 503, "安全统计暂不可用")
		return
	}
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	if before <= 0 {
		before = 1 << 62
	}
	rows, err := guardRows(a.db, "WHERE started>=? AND started<? AND id<? ORDER BY id DESC LIMIT 50", from, end, before)
	if err != nil {
		fail(w, 503, "事件暂不可用")
		return
	}
	states := map[string]string{}
	s, e := a.db.Query("SELECT key,value FROM guard_state WHERE key IN ('enabledAt','evaluatedAt','syncedAt') UNION ALL SELECT key,value FROM audit_meta WHERE key='parseErrors'")
	if e != nil {
		fail(w, 503, "策略状态暂不可用")
		return
	}
	for s.Next() {
		var k, v string
		if e = s.Scan(&k, &v); e != nil {
			s.Close()
			fail(w, 503, "策略状态暂不可用")
			return
		}
		states[k] = v
	}
	s.Close()
	next := int64(0)
	if len(rows) == 50 {
		next = rows[len(rows)-1].ID
	}
	jsonOut(w, 200, map[string]any{"from": from, "to": min(end, now), "timezone": "Asia/Singapore", "summary": map[string]any{"blocked": blocked, "incidents": total, "bans": bans, "ips": ips, "falsePositives": fp, "falseBans": falseBans, "unappealed": unappealed, "active": active}, "records": rows, "next": next, "state": states})
}
func (a *app) guardRecovery(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" || (r.URL.Path != "/portal-api/guard-recovery/inspect" && r.URL.Path != "/portal-api/guard-recovery/redeem") {
		fail(w, 405, "请打开邮件确认页面")
		return
	}
	var in struct {
		Token string `json:"token"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	if !decode(w, r, &in) {
		return
	}
	if !strings.HasPrefix(in.Token, "guard.") || len(in.Token) != 70 {
		fail(w, 410, "链接无效或已过期")
		return
	}
	now := time.Now().Unix()
	var id, expiry int64
	err := a.db.QueryRow("SELECT incident,expires FROM guard_tokens WHERE id=? AND expires>?", digest(in.Token), now).Scan(&id, &expiry)
	if err != nil {
		if err == sql.ErrNoRows {
			fail(w, 410, "链接无效或已过期")
		} else {
			fail(w, 503, "暂时无法验证链接")
		}
		return
	}
	if strings.HasSuffix(r.URL.Path, "/redeem") {
		_, err = a.db.Exec("UPDATE guard_incidents SET review='false_positive',reviewed=?,pending=1 WHERE id=? AND review='unappealed'", now, id)
		if err != nil {
			fail(w, 503, "暂时无法提交解封")
			return
		}
	}
	rows, err := guardRows(a.db, "WHERE id=?", id)
	if err != nil || len(rows) != 1 {
		fail(w, 410, "事件不存在")
		return
	}
	v := rows[0]
	status := "ready"
	if v.Pending {
		status = "pending"
	} else if v.Review != "unappealed" {
		status = "done"
	}
	jsonOut(w, 200, map[string]any{"ip": v.IP, "status": status, "expires": expiry, "scope": v.Scope, "reason": v.Reason, "banExpires": v.Expires, "incident": id})
}

// Private host mail bridge. Tokens only leave captured stdout; never HTTP/logs.
func guardCommand() bool {
	if len(os.Args) < 2 || !strings.HasPrefix(os.Args[1], "security-guard-") {
		return false
	}
	db, err := openDB(env("PORTAL_DB", "portal.db"))
	if err != nil {
		log.Fatal("guard database unavailable")
	}
	defer db.Close()
	now := time.Now().Unix()
	switch os.Args[1] {
	case "security-guard-mail":
		rows, e := guardRows(db, "WHERE mailed=0 ORDER BY id LIMIT 30")
		if e != nil {
			log.Fatal("guard mail unavailable")
		}
		for i := range rows {
			// Multiple delivery attempts may issue multiple valid tokens for the SAME incident.
			// This permits recovery if SMTP accepted but acknowledgement was interrupted.
			raw := "guard." + token()
			if _, e = db.Exec("INSERT INTO guard_tokens VALUES(?,?,?)", digest(raw), rows[i].ID, now+7*86400); e != nil {
				log.Fatal("guard recovery unavailable")
			}
			rows[i].Token = raw
		}
		json.NewEncoder(os.Stdout).Encode(rows)
	case "security-guard-mail-ack":
		if len(os.Args) != 3 {
			log.Fatal("mail id required")
		}
		id, e := strconv.ParseInt(os.Args[2], 10, 64)
		if e != nil || id < 1 {
			log.Fatal("invalid mail id")
		}
		if _, e = db.Exec("UPDATE guard_incidents SET mailed=? WHERE id<=? AND mailed=0", now, id); e != nil {
			log.Fatal("mail acknowledgement failed")
		}
	default:
		log.Fatal("unknown guard command")
	}
	return true
}
