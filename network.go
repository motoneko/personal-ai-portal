package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const networkSchema = `CREATE TABLE IF NOT EXISTS network_limits (id INTEGER PRIMARY KEY CHECK(id=1), download_mbps REAL NOT NULL, upload_mbps REAL NOT NULL);`
const networkInterval = 2 * time.Second
const networkHistorySize = 150

type networkLimits struct {
	DownloadMbps float64 `json:"downloadMbps"`
	UploadMbps   float64 `json:"uploadMbps"`
}
type networkProfile struct {
	Name         string  `json:"name"`
	BaselineMbps float64 `json:"baselineMbps"`
	BurstMbps    float64 `json:"burstMbps"`
	URL          string  `json:"url"`
}
type networkPoint struct {
	Time        time.Time `json:"time"`
	DownloadBps float64   `json:"downloadBps"`
	UploadBps   float64   `json:"uploadBps"`
}
type networkSnapshot struct {
	State         string          `json:"state"`
	Message       string          `json:"message,omitempty"`
	Interfaces    []string        `json:"interfaces"`
	SampleSeconds int             `json:"sampleSeconds"`
	Current       *networkPoint   `json:"current"`
	History       []networkPoint  `json:"history"`
	Limits        networkLimits   `json:"limits"`
	LimitSource   string          `json:"limitSource"`
	Profile       *networkProfile `json:"profile,omitempty"`
}
type networkCounter struct{ rx, tx uint64 }
type networkMonitor struct {
	mu         sync.RWMutex
	root       string
	configured []string
	previous   map[string]networkCounter
	previousAt time.Time
	snapshot   networkSnapshot
}

func newNetworkMonitor(proc, interfaces string) *networkMonitor {
	return &networkMonitor{
		// /proc/net refers to the reader's network namespace even through a
		// host bind mount. Host PID 1 selects the host, not the portal container.
		root:       filepath.Join(proc, "1", "net"),
		configured: strings.FieldsFunc(interfaces, func(r rune) bool { return r == ',' || r == ' ' }),
		snapshot:   networkSnapshot{State: "warming", Message: "正在采集首个速率样本…", SampleSeconds: 2, Interfaces: []string{}, History: []networkPoint{}},
	}
}

func (m *networkMonitor) run(ctx context.Context) {
	ticker := time.NewTicker(networkInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.sample(time.Now())
		}
	}
}

// Default-route interfaces exclude Docker bridges/veth and loopback to avoid
// counting the same traffic once on the host and again on container bridges.
func defaultNetworkInterfaces(v4, v6 string) []string {
	set := map[string]bool{}
	best4, best6 := uint64(math.MaxUint64), uint64(math.MaxUint64)
	for _, line := range strings.Split(v4, "\n") {
		f := strings.Fields(line)
		if len(f) < 8 || f[1] != "00000000" || f[7] != "00000000" {
			continue
		}
		flags, err := strconv.ParseUint(f[3], 16, 32)
		metric, merr := strconv.ParseUint(f[6], 10, 64)
		if err != nil || merr != nil || flags&1 == 0 {
			continue
		}
		if metric < best4 {
			clear(set)
			best4 = metric
		}
		if metric == best4 {
			set[f[0]] = true
		}
	}
	v6Set := map[string]bool{}
	for _, line := range strings.Split(v6, "\n") {
		f := strings.Fields(line)
		if len(f) != 10 || f[0] != strings.Repeat("0", 32) || f[1] != "00" {
			continue
		}
		flags, err := strconv.ParseUint(f[8], 16, 32)
		metric, merr := strconv.ParseUint(f[5], 16, 64)
		if err != nil || merr != nil || flags&1 == 0 || flags&0x200 != 0 || f[9] == "lo" {
			continue
		}
		if metric < best6 {
			clear(v6Set)
			best6 = metric
		}
		if metric == best6 {
			v6Set[f[9]] = true
		}
	}
	for name := range v6Set {
		set[name] = true
	}
	result := []string{}
	for name := range set {
		if name != "lo" && name != "docker0" && !strings.HasPrefix(name, "veth") && !strings.HasPrefix(name, "br-") {
			result = append(result, name)
		}
	}
	slices.Sort(result)
	return result
}

func parseNetworkCounters(raw string, interfaces []string) (map[string]networkCounter, error) {
	result := map[string]networkCounter{}
	for _, line := range strings.Split(raw, "\n") {
		name, rest, ok := strings.Cut(line, ":")
		name = strings.TrimSpace(name)
		if !ok || !slices.Contains(interfaces, name) {
			continue
		}
		f := strings.Fields(rest)
		if len(f) != 16 {
			return nil, errors.New("invalid network counters")
		}
		rx, err1 := strconv.ParseUint(f[0], 10, 64)
		tx, err2 := strconv.ParseUint(f[8], 10, 64)
		if err1 != nil || err2 != nil {
			return nil, errors.New("invalid network counters")
		}
		result[name] = networkCounter{rx, tx}
	}
	if len(result) == 0 || len(result) != len(interfaces) {
		return nil, errors.New("network interface unavailable")
	}
	return result, nil
}

func (m *networkMonitor) sample(now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	names := slices.Clone(m.configured)
	if len(names) == 0 {
		v4, _ := os.ReadFile(filepath.Join(m.root, "route"))
		v6, _ := os.ReadFile(filepath.Join(m.root, "ipv6_route"))
		names = defaultNetworkInterfaces(string(v4), string(v6))
	}
	slices.Sort(names)
	names = slices.Compact(names)
	raw, err := os.ReadFile(filepath.Join(m.root, "dev"))
	counters, parseErr := parseNetworkCounters(string(raw), names)
	if err != nil || parseErr != nil {
		m.snapshot.State, m.snapshot.Message = "unavailable", "暂时无法采集服务器主网卡流量。"
		m.snapshot.Current = nil
		m.previous = nil
		return
	}
	seconds := now.Sub(m.previousAt).Seconds()
	valid := len(m.previous) > 0 && slices.Equal(names, m.snapshot.Interfaces) && seconds > 0 && seconds <= 10
	point := networkPoint{Time: now.UTC()}
	if valid {
		for name, counter := range counters {
			prev, ok := m.previous[name]
			if !ok || counter.rx < prev.rx || counter.tx < prev.tx {
				valid = false
				break
			}
			point.DownloadBps += float64(counter.rx-prev.rx) / seconds
			point.UploadBps += float64(counter.tx-prev.tx) / seconds
		}
	}
	m.previous, m.previousAt = counters, now
	m.snapshot.Interfaces = names
	if !valid {
		m.snapshot.State, m.snapshot.Message = "warming", "正在采集首个速率样本…"
		m.snapshot.Current = nil
		m.snapshot.History = []networkPoint{}
		return
	}
	m.snapshot.State, m.snapshot.Message = "ready", ""
	m.snapshot.Current = &point
	m.snapshot.History = append(m.snapshot.History, point)
	if len(m.snapshot.History) > networkHistorySize {
		m.snapshot.History = slices.Clone(m.snapshot.History[len(m.snapshot.History)-networkHistorySize:])
	}
}

func (m *networkMonitor) read() networkSnapshot {
	if m == nil {
		return networkSnapshot{State: "unavailable", Message: "暂时无法采集服务器主网卡流量。", SampleSeconds: 2, Interfaces: []string{}, History: []networkPoint{}}
	}
	m.mu.RLock()
	defer m.mu.RUnlock()
	result := m.snapshot
	result.Interfaces = slices.Clone(result.Interfaces)
	result.History = slices.Clone(result.History)
	if result.Current != nil {
		current := *result.Current
		result.Current = &current
	}
	return result
}

func (a *app) networkStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method == "PUT" {
		var limits *networkLimits
		decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		decoder.DisallowUnknownFields()
		if decoder.Decode(&limits) != nil || limits == nil || decoder.Decode(new(any)) != io.EOF || !validNetworkLimit(limits.DownloadMbps) || !validNetworkLimit(limits.UploadMbps) {
			fail(w, 400, "带宽上限请填写 0–1000000 Mbps 的数字；0 表示未设置。")
			return
		}
		if _, err := a.db.Exec("INSERT INTO network_limits VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET download_mbps=excluded.download_mbps,upload_mbps=excluded.upload_mbps", limits.DownloadMbps, limits.UploadMbps); err != nil {
			fail(w, 500, "带宽上限保存失败，请重试。")
			return
		}
	} else if r.Method == "DELETE" {
		if _, err := a.db.Exec("DELETE FROM network_limits WHERE id=1"); err != nil {
			fail(w, 500, "恢复带宽配置失败，请重试。")
			return
		}
	} else if r.Method != "GET" {
		fail(w, 405, "不支持此方法")
		return
	}
	snapshot := a.network.read()
	switch env("PORTAL_NETWORK_PROFILE", "") {
	case "aws-t3.micro":
		snapshot.Profile = &networkProfile{Name: "AWS t3.micro", BaselineMbps: 64, BurstMbps: 5000, URL: "https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html#gp_network"}
	case "aws-t3.small":
		snapshot.Profile = &networkProfile{Name: "AWS t3.small", BaselineMbps: 128, BurstMbps: 5000, URL: "https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html#gp_network"}
	}
	err := a.db.QueryRow("SELECT download_mbps,upload_mbps FROM network_limits WHERE id=1").Scan(&snapshot.Limits.DownloadMbps, &snapshot.Limits.UploadMbps)
	if errors.Is(err, sql.ErrNoRows) {
		snapshot.LimitSource = "unset"
		if snapshot.Profile != nil {
			snapshot.Limits = networkLimits{snapshot.Profile.BurstMbps, snapshot.Profile.BurstMbps}
			snapshot.LimitSource = "profile"
		}
	} else if err != nil {
		fail(w, 500, "带宽配置读取失败，请重试。")
		return
	} else {
		snapshot.LimitSource = "manual"
	}
	jsonOut(w, 200, snapshot)
}

func validNetworkLimit(n float64) bool {
	return !math.IsNaN(n) && !math.IsInf(n, 0) && n >= 0 && n <= 1000000
}
