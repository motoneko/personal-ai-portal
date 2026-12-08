package main

import (
	"fmt"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
)

type auditFilter struct {
	where       string
	args        []any
	from, until int64
}

func parseAuditFilter(q url.Values, now int64) (auditFilter, error) {
	f := auditFilter{until: now}
	hours, _ := strconv.Atoi(q.Get("hours"))
	if hours != 1 && hours != 24 && hours != 168 && hours != 720 {
		hours = 24
	}
	f.from = now - int64(hours)*3600
	if q.Get("from") != "" || q.Get("to") != "" {
		var err error
		f.from, err = strconv.ParseInt(q.Get("from"), 10, 64)
		if err != nil {
			return f, fmt.Errorf("开始时间无效")
		}
		f.until, err = strconv.ParseInt(q.Get("to"), 10, 64)
		if err != nil {
			return f, fmt.Errorf("结束时间无效")
		}
		if f.from <= 0 || f.until < f.from || f.until-f.from > 30*86400 || f.until > now+60 {
			return f, fmt.Errorf("请选择不超过 30 天、结束时间不晚于当前时间的范围")
		}
	}
	f.where = "at>=? AND at<=?"
	f.args = []any{f.from, f.until}
	add := func(sql string, arg any) { f.where += " AND " + sql; f.args = append(f.args, arg) }
	if ip := q.Get("ip"); ip != "" {
		addr, err := netip.ParseAddr(ip)
		if err != nil {
			return f, fmt.Errorf("请输入完整的 IPv4 或 IPv6 地址")
		}
		add("ip=?", addr.Unmap().String())
	}
	if excluded := q.Get("exclude_ip"); excluded != "" {
		ips := strings.Split(excluded, ",")
		if len(ips) > 20 {
			return f, fmt.Errorf("最多排除 20 个 IP")
		}
		marks := make([]string, 0, len(ips))
		for _, ip := range ips {
			addr, err := netip.ParseAddr(strings.TrimSpace(ip))
			if err != nil {
				return f, fmt.Errorf("排除 IP 中包含无效地址")
			}
			marks = append(marks, "?")
			f.args = append(f.args, addr.Unmap().String())
		}
		f.where += " AND ip NOT IN (" + strings.Join(marks, ",") + ")"
	}
	switch kind := q.Get("kind"); kind {
	case "", "all":
	case "login":
		f.where += " AND kind IN ('login_failed','login_success','global_throttle','login_blocked')"
	case "attack":
		f.where += " AND kind IN ('probe','ban','origin_rejected')"
	case "rejected":
		add("kind=?", "request_rejected")
	case "visit", "login_failed", "login_success", "login_blocked", "global_throttle", "probe", "ban", "unban", "origin_rejected", "request_rejected":
		add("kind=?", kind)
	default:
		return f, fmt.Errorf("事件类型无效")
	}
	if route := q.Get("route"); route != "" {
		if len(route) > 160 || strings.ContainsAny(route, "\r\n\x00") {
			return f, fmt.Errorf("访问入口无效")
		}
		if route == "(auth)" {
			route = ""
		}
		add("route=?", route)
	}
	switch method := q.Get("method"); method {
	case "":
	case "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "CONNECT", "TRACE":
		add("method=?", method)
	default:
		return f, fmt.Errorf("HTTP 方法无效")
	}
	if status := q.Get("status"); status != "" {
		switch status {
		case "none":
			add("status=?", 0)
		case "1xx", "2xx", "3xx", "4xx", "5xx":
			n := int(status[0]-'0') * 100
			f.where += " AND status>=? AND status<?"
			f.args = append(f.args, n, n+100)
		default:
			n, err := strconv.Atoi(status)
			if err != nil || n < 100 || n > 599 {
				return f, fmt.Errorf("HTTP 状态码应为 100–599 或状态类别")
			}
			add("status=?", n)
		}
	}
	switch q.Get("banned") {
	case "":
	case "active":
		f.where += " AND (EXISTS (SELECT 1 FROM login_bans b WHERE b.ip=audit_events.ip AND b.expires>?) OR EXISTS (SELECT 1 FROM guard_incidents g WHERE g.ip=audit_events.ip AND g.scope='web' AND g.released=0 AND g.pending=0 AND g.expires>?))"
		f.args = append(f.args, now, now)
	default:
		return f, fmt.Errorf("封禁筛选无效")
	}
	if snapshot := q.Get("snapshot"); snapshot != "" {
		n, err := strconv.ParseInt(snapshot, 10, 64)
		if err != nil || n < 0 {
			return f, fmt.Errorf("记录快照无效")
		}
		add("id<=?", n)
	}
	return f, nil
}

type auditCount struct {
	Key   string `json:"key"`
	Count int    `json:"count"`
}
type auditBucket struct {
	At        int64 `json:"at"`
	Total     int   `json:"total"`
	Failed    int   `json:"failed"`
	Suspected int   `json:"suspected"`
}

func (a *app) auditBreakdowns(f auditFilter) (map[string]any, error) {
	result := map[string]any{}
	// Column names are constants; all user values remain bound parameters.
	for _, column := range []string{"route", "kind", "status", "method"} {
		rows, err := a.db.Query("SELECT CAST("+column+" AS TEXT),count(*) FROM audit_events WHERE "+f.where+" GROUP BY "+column+" ORDER BY count(*) DESC,"+column+" LIMIT 12", f.args...)
		if err != nil {
			return nil, err
		}
		items := []auditCount{}
		for rows.Next() {
			var v auditCount
			if err = rows.Scan(&v.Key, &v.Count); err != nil {
				rows.Close()
				return nil, err
			}
			items = append(items, v)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return nil, err
		}
		result[column] = items
	}
	step := int64(3600)
	if f.until-f.from > 48*3600 {
		step = 86400
	}
	args := append([]any{step, step}, f.args...)
	rows, err := a.db.Query("SELECT (at/?)*?,count(*),sum(kind='login_failed'),sum(kind IN ('probe','ban','origin_rejected')) FROM audit_events WHERE "+f.where+" GROUP BY 1 ORDER BY 1", args...)
	if err != nil {
		return nil, err
	}
	buckets := map[int64]auditBucket{}
	for rows.Next() {
		var b auditBucket
		if err = rows.Scan(&b.At, &b.Total, &b.Failed, &b.Suspected); err != nil {
			rows.Close()
			return nil, err
		}
		buckets[b.At] = b
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	timeline := []auditBucket{}
	for at := f.from / step * step; at <= f.until; at += step {
		v := buckets[at]
		v.At = at
		timeline = append(timeline, v)
	}
	result["timeline"] = timeline
	result["bucketSeconds"] = step
	return result, nil
}
