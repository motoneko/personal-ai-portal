package main

import (
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestLinks(t *testing.T) {
	now := time.Now()
	l := &link{source: "192.0.2.1", entry: "vpn.example", route: "cdn", opened: now}
	b := &bridge{}
	b.links.Store("vless-ws:51234", l)
	m := &monitor{bridge: b}
	row := tracked{ID: "12341234-1111-2222-3333-444444444444", Start: now, Upload: 190, Download: 590}
	row.Metadata.Type = "vless/vless-ws"
	row.Metadata.Host = "Docs.example"
	row.Metadata.SourcePort = "51234"
	row.Metadata.SourceIP = "127.0.0.1"
	row.Metadata.DestinationIP = "203.0.113.8"
	row.Metadata.DestinationPort = "443"
	nonce := l.ping(now)
	l.pong("wrong", now)
	if l.snapshot(now).Count != 0 {
		t.Fatal("unexpected reply")
	}
	l.pong(nonce, now.Add(180*time.Millisecond))
	m.last = m.measure([]tracked{row}, now.Add(time.Second))
	f := m.last.Rows[0]
	if f.Source != "192.0.2.1" || f.Entry != "vpn.example" || f.Target != "docs.example" || f.Port != 443 || f.Route != "cdn" || f.Up != nil || *f.Heartbeat.RTT != 180 {
		t.Fatalf("first sample %+v", f)
	}
	l.ping(now.Add(time.Second))
	row.Upload += 500
	row.Download += 5000
	m.last = m.measure([]tracked{row}, now.Add(6*time.Second))
	f = m.last.Rows[0]
	if *f.Up != 100 || *f.Down != 1000 || f.Heartbeat.Count != 2 || f.Heartbeat.Miss != 1 {
		t.Fatalf("bad delta %+v", f)
	}
	row.Start = now.Add(-time.Hour)
	row.Metadata.Host = "192.0.2.1"
	f = m.measure([]tracked{row}, now.Add(7*time.Second)).Rows[0]
	if f.Heartbeat != nil || f.Source != "" || f.Target != "" || f.Up != nil {
		t.Fatal("stale or false attribution")
	}
	row.Metadata.Type = "socks/other"
	if len(m.measure([]tracked{row}, now).Rows) != 0 {
		t.Fatal("foreign inbound exposed")
	}
	if rate(1, 44, time.Second) != nil || rate(2, 1, 15*time.Second) != nil {
		t.Fatal("counter rollback or stale sample")
	}
}
func TestDatagramScope(t *testing.T) {
	m := monitor{bridge: &bridge{}}
	x := &m.experiments[0]
	b := make([]byte, 17)
	copy(b, []byte("QZU1"))
	now := time.Now()
	binary.BigEndian.PutUint64(b[4:], 1313)
	if !x.process(b, "peer", now) {
		t.Fatal("test start")
	}
	b[12] = 255
	b[13] = 40
	b[14] = 38
	b[16] = 82
	if x.process(b, "other", now) || !x.process(b, "peer", now) {
		t.Fatal("wrong client")
	}
	row := tracked{ID: "12341234-1111-2222-3333-444444444444", Start: now}
	row.Metadata.Type = "hysteria2/hysteria2"
	row.Metadata.Network = "udp"
	row.Metadata.DestinationIP = "127.0.0.1"
	row.Metadata.DestinationPort = "16110"
	f := m.measure([]tracked{row}, now).Rows[0]
	if !f.Probe || f.Datagram.Miss != 2 || f.Datagram.RTT != 82 {
		t.Fatal("wrong sample")
	}
	if m.measure([]tracked{row, row}, now).Rows[0].Datagram != nil || x.read(now, now.Add(time.Minute)) != nil {
		t.Fatal("ambiguous or old data")
	}
}
func TestNoBroadControls(t *testing.T) {
	m := monitor{}
	for _, path := range []string{"/connections", "/connections/", "/connections/../configs", "/connections/12341234-1111-2222-3333-444444444444", "/configs"} {
		rr := httptest.NewRecorder()
		m.ServeHTTP(rr, httptest.NewRequest("DELETE", path, nil))
		if rr.Code != http.StatusBadRequest && rr.Code != http.StatusNotFound {
			t.Fatal(path)
		}
	}
}

func TestDrainingStreams(t *testing.T) {
	src := "0 0 127.0.0.1:10081 127.0.0.1:6711 ino:832 sk:1\n\t bytes_received:120 bytes_acked:231\n" +
		"0 0 127.0.0.1:443 127.0.0.1:8819 ino:993\n\t bytes_received:111\n" +
		"0 0 127.0.0.1:10000 127.0.0.1:8819 ino:234\n\t segs_out:1\n" +
		"0 0 [::]:8443 [::ffff:192.0.2.8]:51234 ino:897 cgroup:/system.slice/qizhan-extra-proxies.service\n\t bytes_received:121\n"
	rows := parseLegacy(src, false)
	if len(rows) != 1 || rows[0].Protocol != "VMess" || rows[0].Upload != 120 || rows[0].Download != 231 || uuid.MatchString(rows[0].ID) || rows[0].Source != "" {
		t.Fatal(rows)
	}
	rows = parseLegacy(src, true)
	if len(rows) != 2 || rows[1].Source != "192.0.2.8" {
		t.Fatal(rows)
	}
}
