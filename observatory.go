package main

import (
	"database/sql"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	maxmind "github.com/oschwald/maxminddb-golang"
)

const auditSchema = `CREATE TABLE IF NOT EXISTS audit_events (id INTEGER PRIMARY KEY, source TEXT UNIQUE, at INTEGER NOT NULL, kind TEXT NOT NULL, ip TEXT NOT NULL, route TEXT NOT NULL DEFAULT '', method TEXT NOT NULL DEFAULT '', status INTEGER NOT NULL DEFAULT 0); CREATE INDEX IF NOT EXISTS audit_time ON audit_events(at); CREATE INDEX IF NOT EXISTS audit_kind ON audit_events(kind,at); CREATE INDEX IF NOT EXISTS audit_ip ON audit_events(ip,at); CREATE TABLE IF NOT EXISTS audit_meta (key TEXT PRIMARY KEY,value TEXT NOT NULL);`

func auditInsert(db *sql.DB, kind, ip string) {
	if addr, e := netip.ParseAddr(ip); e == nil {
		ip = addr.Unmap().String()
	} else {
		ip = "unknown"
	}
	if _, e := db.Exec("INSERT INTO audit_events(at,kind,ip) VALUES(?,?,?)", time.Now().Unix(), kind, ip); e != nil {
		return
	}
}

type auditRow struct {
	ID       int64          `json:"id"`
	At       int64          `json:"at"`
	Kind     string         `json:"kind"`
	IP       string         `json:"ip"`
	Route    string         `json:"route"`
	Method   string         `json:"method"`
	Status   int            `json:"status"`
	Location *auditLocation `json:"location,omitempty"`
}
type auditLocation struct {
	Country string  `json:"country"`
	City    string  `json:"city"`
	Lat     float64 `json:"lat"`
	Lon     float64 `json:"lon"`
}

var geoState struct {
	sync.Mutex
	reader   *maxmind.Reader
	modified time.Time
}

func geoLookup(ip string) *auditLocation {
	addr, e := netip.ParseAddr(ip)
	if e != nil || addr.IsPrivate() || addr.IsLoopback() || !addr.IsGlobalUnicast() {
		return nil
	}
	geoState.Lock()
	defer geoState.Unlock()
	reader := geoReaderLocked()
	if reader == nil {
		return nil
	}
	return lookupLocation(reader, ip)
}

// Caller holds geoState.Mutex while using the memory-mapped database.
func geoReaderLocked() *maxmind.Reader {
	path := env("PORTAL_GEOIP_DB", filepath.Join(filepath.Dir(env("PORTAL_DB", "portal.db")), "security", "city.mmdb"))
	st, e := os.Stat(path)
	if e != nil {
		return nil
	}
	if geoState.reader == nil || !st.ModTime().Equal(geoState.modified) {
		r, e := maxmind.Open(path)
		if e != nil {
			return nil
		}
		if geoState.reader != nil {
			geoState.reader.Close()
		}
		geoState.reader = r
		geoState.modified = st.ModTime()
	}
	return geoState.reader
}

func lookupLocation(reader *maxmind.Reader, ip string) *auditLocation {
	var v struct {
		Country struct {
			Names map[string]string `maxminddb:"names"`
		} `maxminddb:"country"`
		City struct {
			Names map[string]string `maxminddb:"names"`
		} `maxminddb:"city"`
		Location struct {
			Latitude  *float64 `maxminddb:"latitude"`
			Longitude *float64 `maxminddb:"longitude"`
		} `maxminddb:"location"`
	}
	if reader.Lookup(net.ParseIP(ip), &v) != nil || v.Location.Latitude == nil || v.Location.Longitude == nil {
		return nil
	}
	name := func(m map[string]string) string {
		if m["zh-CN"] != "" {
			return m["zh-CN"]
		}
		return m["en"]
	}
	return &auditLocation{name(v.Country.Names), name(v.City.Names), *v.Location.Latitude, *v.Location.Longitude}
}
func (a *app) observatory(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter, err := parseAuditFilter(q, time.Now().Unix())
	if err != nil {
		fail(w, 400, err.Error())
		return
	}
	var snapshot int64
	if q.Get("snapshot") != "" {
		snapshot, _ = strconv.ParseInt(q.Get("snapshot"), 10, 64)
	} else {
		if err = a.db.QueryRow("SELECT coalesce(max(id),0) FROM audit_events").Scan(&snapshot); err != nil {
			fail(w, 500, "记录暂不可用")
			return
		}
		filter.where += " AND id<=?"
		filter.args = append(filter.args, snapshot)
	}
	where, args := filter.where, filter.args
	summary := struct {
		Total      int   `json:"total"`
		Successful int   `json:"successful"`
		Rejected   int   `json:"rejected"`
		Routes     int   `json:"routes"`
		Latest     int64 `json:"latest"`
		IPs        int   `json:"ips"`
		Visits     int   `json:"visits"`
		Failed     int   `json:"failed"`
		Suspected  int   `json:"suspected"`
	}{}
	e := a.db.QueryRow("SELECT count(*),count(DISTINCT ip),coalesce(sum(kind='visit'),0),coalesce(sum(kind='login_failed'),0),coalesce(sum(kind IN ('probe','ban','origin_rejected')),0),coalesce(sum(kind='login_success'),0),coalesce(sum(kind='request_rejected'),0),count(DISTINCT route),coalesce(max(at),0) FROM audit_events WHERE "+where, args...).Scan(&summary.Total, &summary.IPs, &summary.Visits, &summary.Failed, &summary.Suspected, &summary.Successful, &summary.Rejected, &summary.Routes, &summary.Latest)
	if e != nil {
		fail(w, 500, "记录暂不可用")
		return
	}
	breakdowns, err := a.auditBreakdowns(filter)
	if err != nil {
		fail(w, 500, "统计暂不可用")
		return
	}
	type point struct {
		IP         string         `json:"ip"`
		First      int64          `json:"first"`
		Last       int64          `json:"last"`
		Count      int            `json:"count"`
		Failed     int            `json:"failed"`
		Suspicious int            `json:"suspicious"`
		Location   *auditLocation `json:"location,omitempty"`
	}
	points := []point{}
	rows, e := a.db.Query("SELECT ip,count(*),sum(kind='login_failed'),sum(kind IN ('probe','ban','origin_rejected')),min(at),max(at) FROM audit_events WHERE "+where+" GROUP BY ip ORDER BY count(*) DESC,ip LIMIT 500", args...)
	if e != nil {
		fail(w, 500, "记录暂不可用")
		return
	}
	for rows.Next() {
		var p point
		if rows.Scan(&p.IP, &p.Count, &p.Failed, &p.Suspicious, &p.First, &p.Last) == nil {
			points = append(points, p)
		}
	}
	rows.Close()
	locations := map[string]*auditLocation{}
	located := 0
	for i := range points {
		points[i].Location = geoLookup(points[i].IP)
		locations[points[i].IP] = points[i].Location
		if points[i].Location != nil {
			located++
		}
	}
	if before, _ := strconv.ParseInt(q.Get("before"), 10, 64); before > 0 {
		where += " AND id<?"
		args = append(args, before)
	}
	records := []auditRow{}
	rows, e = a.db.Query("SELECT id,at,kind,ip,route,method,status FROM audit_events WHERE "+where+" ORDER BY id DESC LIMIT 51", args...)
	if e != nil {
		fail(w, 500, "记录暂不可用")
		return
	}
	for rows.Next() {
		var v auditRow
		if rows.Scan(&v.ID, &v.At, &v.Kind, &v.IP, &v.Route, &v.Method, &v.Status) == nil {
			records = append(records, v)
		}
	}
	rows.Close()
	var next int64
	if len(records) > 50 {
		records = records[:50]
		next = records[49].ID
	}
	for i := range records {
		loc, ok := locations[records[i].IP]
		if !ok {
			loc = geoLookup(records[i].IP)
		}
		records[i].Location = loc
	}
	bans := []map[string]any{}
	rows, e = a.db.Query("SELECT ip,expires FROM login_bans WHERE expires>? ORDER BY expires DESC LIMIT 100", time.Now().Unix())
	if e == nil {
		for rows.Next() {
			var ip string
			var expiry int64
			if rows.Scan(&ip, &expiry) == nil {
				bans = append(bans, map[string]any{"ip": ip, "expires": expiry})
			}
		}
		rows.Close()
	}
	meta := map[string]string{}
	rows, e = a.db.Query("SELECT key,value FROM audit_meta")
	if e == nil {
		for rows.Next() {
			var k, v string
			rows.Scan(&k, &v)
			meta[k] = v
		}
		rows.Close()
	}
	geoState.Lock()
	geoReady := geoReaderLocked() != nil
	geoState.Unlock()
	viewerIP := ""
	if addr, err := netip.ParseAddr(a.clientIP(r)); err == nil {
		viewerIP = addr.Unmap().String()
	}
	jsonOut(w, 200, map[string]any{"summary": summary, "viewerIP": viewerIP, "breakdowns": breakdowns, "snapshot": snapshot, "range": map[string]int64{"from": filter.from, "to": filter.until}, "records": records, "points": points, "located": located, "next": next, "bans": bans, "meta": meta, "geoReady": geoReady, "retentionDays": 30, "limit": 200000})
}
