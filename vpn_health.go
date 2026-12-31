package main

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"time"
)

type linkBucket struct {
	Peaks   map[string]int64   `json:"peaks,omitempty"`
	At      int64              `json:"at"`
	Metrics map[string]int64   `json:"metrics"`
	Checks  map[string][]int64 `json:"checks"`
}

// Keep this optional so a collector upgrade cannot hide direct-path history.
type originSnapshot struct {
	CDN    *originPath `json:"cdn,omitempty"`
	Tunnel *originPath `json:"tunnel,omitempty"`
}
type originPath struct {
	Count    int      `json:"count"`
	Sampled  int      `json:"sampled"`
	MedianUs *uint64  `json:"medianUs,omitempty"`
	PeakUs   *uint64  `json:"peakUs,omitempty"`
	Rx       *uint64  `json:"rx,omitempty"`
	Tx       *uint64  `json:"tx,omitempty"`
	Events   *uint64  `json:"events,omitempty"`
	Sites    []string `json:"sites,omitempty"`
}

var originSite = regexp.MustCompile(`^[A-Z]{3}[0-9]{1,3}$`)

func (p *originPath) valid(tunnel bool) bool {
	if p == nil {
		return true
	}
	if p.Count < 0 || p.Sampled < 0 || p.Sampled > p.Count ||
		(p.Sampled > 0) != (p.Rx != nil) || (p.Rx == nil) != (p.Tx == nil) || (p.Rx == nil) != (p.Events == nil) ||
		(p.MedianUs == nil) != (p.PeakUs == nil) || (p.MedianUs != nil && (*p.MedianUs > *p.PeakUs || p.Count == 0)) {
		return false
	}
	if (!tunnel && len(p.Sites) > 0) || (tunnel && (len(p.Sites) != p.Count || p.Count > 64)) {
		return false
	}
	for _, s := range p.Sites {
		if !originSite.MatchString(s) {
			return false
		}
	}
	return true
}

type linkReport struct {
	Origin      *originSnapshot  `json:"origin,omitempty"`
	At          int64            `json:"at"`
	HostAt      int64            `json:"hostAt"`
	ClientAt    int64            `json:"clientAt"`
	Width       int              `json:"width"`
	Live        map[string]int64 `json:"live"`
	Bins        []linkBucket     `json:"bins"`
	Stale       bool             `json:"stale"`
	ClientStale bool             `json:"clientStale"`
	HostStale   bool             `json:"hostStale"`
}

func validLinkMetrics(m map[string]int64) bool {
	if m == nil {
		return false
	}
	for k, v := range m {
		if v < 0 || !slices.Contains([]string{"pps", "rx", "tx", "ct", "retrans", "segments", "rxError", "listenDrop", "memory", "high", "throttle", "available", "cpu", "samples"}, k) {
			return false
		}
	}
	return true
}

func (s *linkReport) valid(width, limit int) bool {
	if s.At <= 0 || s.Width != width || !validLinkMetrics(s.Live) || len(s.Bins) > limit || len(s.Bins) == 0 {
		return false
	}
	var prev int64
	for _, b := range s.Bins {
		if b.At <= prev || b.At > s.At || !validLinkMetrics(b.Metrics) || b.Checks == nil {
			return false
		}
		prev = b.At
		for k, v := range b.Checks {
			if !slices.Contains([]string{"host_tls443", "host_tls8443", "host_quic8443", "client_tls443", "client_tls8443", "client_quic8443", "client_ss", "client_vmess", "client_vless", "client_anytls", "client_hysteria2"}, k) || len(v) != 3 || v[0] < 0 || v[1] <= 0 || v[0] > v[1] || v[2] < 0 {
				return false
			}
		}
		for key, peak := range b.Peaks {
			check, ok := b.Checks[key]
			if !ok || check[0] == 0 || peak < 0 || peak > check[2] {
				return false
			}
		}
	}
	return true
}

func vpnHealth(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	span := r.URL.Query().Get("range")
	if span == "" {
		span = "1h"
	}
	sizes := map[string][2]int{"1h": {60, 60}, "24h": {900, 96}, "7d": {7200, 84}, "30d": {21600, 120}}
	size, ok := sizes[span]
	if !ok {
		fail(w, 400, "不支持的时间范围")
		return
	}
	root := env("PORTAL_LINK_DIR", "/run/qizhan-link")
	file, err := os.Open(filepath.Join(root, span+".json"))
	if os.IsNotExist(err) {
		jsonOut(w, 200, map[string]bool{"unavailable": true})
		return
	}
	var s linkReport
	if err == nil {
		defer file.Close()
		var b []byte
		b, err = io.ReadAll(io.LimitReader(file, 512*1024))
		if err == nil {
			err = json.Unmarshal(b, &s)
		}
	}
	if err != nil || !s.valid(size[0], size[1]) {
		fail(w, 503, "直连历史暂时无法读取")
		return
	}
	if s.Origin != nil && (!s.Origin.CDN.valid(false) || !s.Origin.Tunnel.valid(true)) {
		s.Origin = nil
	}
	now := time.Now().Unix()
	s.Stale = now-s.At > 35 || now < s.At-15
	s.ClientStale = s.Stale || now-s.ClientAt > 330
	s.HostStale = s.Stale || now-s.HostAt > 300
	jsonOut(w, 200, s)
}
