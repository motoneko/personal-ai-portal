package main

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func networkFixture(t *testing.T) (string, func(string, uint64, uint64)) {
	t.Helper()
	root := t.TempDir()
	net := filepath.Join(root, "1", "net")
	if err := os.MkdirAll(net, 0700); err != nil {
		t.Fatal(err)
	}
	write := func(name string, rx, tx uint64) {
		t.Helper()
		route := fmt.Sprintf("Iface Destination Gateway Flags RefCnt Use Metric Mask\n%s 00000000 0100000A 0003 0 0 100 00000000\n", name)
		dev := fmt.Sprintf("Inter-| Receive | Transmit\n face |bytes packets errs drop fifo frame compressed multicast|bytes packets errs drop fifo colls carrier compressed\nlo: 999999999 0 0 0 0 0 0 0 999999999 0 0 0 0 0 0 0\nbr-test: 999999999 0 0 0 0 0 0 0 999999999 0 0 0 0 0 0 0\n%s: %d 0 0 0 0 0 0 0 %d 0 0 0 0 0 0 0\n", name, rx, tx)
		for file, data := range map[string]string{"route": route, "dev": dev} {
			if err := os.WriteFile(filepath.Join(net, file), []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
		}
	}
	return root, write
}

func TestNetworkHostNamespaceRatesAndCounterResets(t *testing.T) {
	root, write := networkFixture(t)
	m := newNetworkMonitor(root, "")
	at := time.Now()
	write("ens5", 1000, 500)
	m.sample(at)
	if s := m.read(); s.State != "warming" || s.Current != nil {
		t.Fatal("first sample presented as a rate", s)
	}
	write("ens5", 2501000, 1000500)
	m.sample(at.Add(2 * time.Second))
	s := m.read()
	if s.State != "ready" || s.Current.DownloadBps != 1250000 || s.Current.UploadBps != 500000 || !slices.Equal(s.Interfaces, []string{"ens5"}) {
		t.Fatal(s)
	}
	// Snapshot ownership must not let an HTTP caller corrupt the sampler.
	s.History[0].DownloadBps = 99
	s.Current.UploadBps = 99
	s.Interfaces[0] = "lo"
	if m.read().Current.UploadBps != 500000 || m.read().History[0].DownloadBps != 1250000 || m.read().Interfaces[0] != "ens5" {
		t.Fatal("shared snapshot memory")
	}
	write("ens5", 50, 20)
	m.sample(at.Add(4 * time.Second))
	if s := m.read(); s.State != "warming" || s.Current != nil || len(s.History) != 0 {
		t.Fatal("counter reset became a huge/negative rate", s)
	}
	write("ens5", 2050, 1020)
	m.sample(at.Add(6 * time.Second))
	if m.read().Current.DownloadBps != 1000 {
		t.Fatal(m.read())
	}
	write("ens6", 999999999, 999999999)
	m.sample(at.Add(8 * time.Second))
	if s := m.read(); s.Current != nil || s.State != "warming" {
		t.Fatal("interface switch reused old counters", s)
	}
	m.sample(at.Add(25 * time.Second))
	if m.read().Current != nil {
		t.Fatal("long sampling gap reported as current throughput")
	}
}

func TestNetworkDefaultRoutesAndValidation(t *testing.T) {
	v4 := "ens6 00000000 00000001 0003 0 0 200 00000000\nens5 00000000 00000001 0003 0 0 100 00000000\ndocker0 0000000A 00000000 0001 0 0 0 000000FF\n"
	v6 := strings.Repeat("0", 32) + " 00 " + strings.Repeat("0", 32) + " 00 " + strings.Repeat("0", 32) + " 00000064 00000000 00000000 00000001 ens5\n"
	v6 += strings.Repeat("0", 32) + " 00 " + strings.Repeat("0", 32) + " 00 " + strings.Repeat("0", 32) + " ffffffff 00000000 00000000 00200200 lo\n"
	if got := defaultNetworkInterfaces(v4, v6); !slices.Equal(got, []string{"ens5"}) {
		t.Fatal(got)
	}
	if got := defaultNetworkInterfaces("", v6); !slices.Equal(got, []string{"ens5"}) {
		t.Fatal("IPv6-only default not detected", got)
	}
	for _, raw := range []string{"ens5: 1 2", "ens5: nope 0 0 0 0 0 0 0 3 0 0 0 0 0 0 0", "lo: 1 0 0 0 0 0 0 0 3 0 0 0 0 0 0 0"} {
		if _, err := parseNetworkCounters(raw, []string{"ens5"}); err == nil {
			t.Fatal("invalid counters accepted", raw)
		}
	}
}

func TestNetworkMissingHostDoesNotFallBackToContainer(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "net"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "net", "dev"), []byte("eth0: 1000 0 0 0 0 0 0 0 1000 0 0 0 0 0 0 0"), 0600); err != nil {
		t.Fatal(err)
	}
	m := newNetworkMonitor(root, "eth0")
	m.sample(time.Now())
	if s := m.read(); s.State != "unavailable" || s.Current != nil {
		t.Fatal("container counters masqueraded as host metrics", s)
	}
}

func TestNetworkHistoryBoundedAndConcurrentSnapshots(t *testing.T) {
	root, write := networkFixture(t)
	write("ens5", 1000, 2000)
	m := newNetworkMonitor(root, "ens5,ens5")
	start := time.Now()
	var readers sync.WaitGroup
	for range 4 {
		readers.Go(func() {
			for range 400 {
				_ = m.read()
			}
		})
	}
	for i := 0; i < 400; i++ {
		m.sample(start.Add(time.Duration(i) * networkInterval))
	}
	readers.Wait()
	s := m.read()
	if len(s.History) != networkHistorySize || s.Current.DownloadBps != 0 || !slices.Equal(s.Interfaces, []string{"ens5"}) {
		t.Fatal(s)
	}
}

func TestNetworkLimitsAuthenticationValidationPersistenceAndProfile(t *testing.T) {
	a := testApp(t)
	t.Setenv("PORTAL_NETWORK_PROFILE", "aws-t3.micro")
	for _, method := range []string{"GET", "PUT", "DELETE"} {
		if w := request(a, method, "/portal-api/status/network", `{}`, nil, a.origin); w.Code != 401 {
			t.Fatalf("anonymous %s: %d", method, w.Code)
		}
	}
	cookie := loginCookie(t, a)
	read := func() networkSnapshot {
		t.Helper()
		w := request(a, "GET", "/portal-api/status/network", "", cookie, "")
		var result networkSnapshot
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatal(w.Code, w.Body.String())
		}
		return result
	}
	if s := read(); s.LimitSource != "profile" || s.Limits.DownloadMbps != 5000 || s.Profile.BaselineMbps != 64 {
		t.Fatal(s)
	}
	for _, method := range []string{"PUT", "DELETE"} {
		if w := request(a, method, "/portal-api/status/network", `{}`, cookie, "https://evil.test"); w.Code != 403 {
			t.Fatal("cross-origin configuration accepted")
		}
	}
	for _, body := range []string{`null`, `{"downloadMbps":-1}`, `{"uploadMbps":1000001}`, `{"downloadMbps":"100"}`, `{"url":"http://example.test"}`, `{} {}`} {
		if w := request(a, "PUT", "/portal-api/status/network", body, cookie, a.origin); w.Code != 400 {
			t.Fatal("invalid limit accepted", w.Code, body)
		}
	}
	if w := request(a, "PUT", "/portal-api/status/network", `{"downloadMbps":200,"uploadMbps":100.5}`, cookie, a.origin); w.Code != 200 {
		t.Fatal(w.Code, w.Body.String())
	}
	if s := read(); s.LimitSource != "manual" || s.Limits.DownloadMbps != 200 || s.Limits.UploadMbps != 100.5 {
		t.Fatal(s)
	}
	// Reopening the same database must retain the configuration across deploys.
	var file string
	if err := a.db.QueryRow("SELECT file FROM pragma_database_list WHERE name='main'").Scan(&file); err != nil {
		t.Fatal(err)
	}
	db, err := openDB(file)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var down float64
	if err = db.QueryRow("SELECT download_mbps FROM network_limits WHERE id=1").Scan(&down); err != nil || down != 200 {
		t.Fatal("limits not persisted", err, down)
	}
	if w := request(a, "DELETE", "/portal-api/status/network", `{}`, cookie, a.origin); w.Code != 200 {
		t.Fatal(w.Code)
	}
	if read().LimitSource != "profile" {
		t.Fatal("profile restore failed")
	}
	t.Setenv("PORTAL_NETWORK_PROFILE", "aws-t3.small")
	if s := read(); s.Profile == nil || s.Profile.Name != "AWS t3.small" || s.Profile.BaselineMbps != 128 || s.Profile.BurstMbps != 5000 || s.LimitSource != "profile" {
		t.Fatal("migrated instance profile incorrect", s)
	}
	t.Setenv("PORTAL_NETWORK_PROFILE", "")
	if s := read(); s.LimitSource != "unset" || s.Limits.DownloadMbps != 0 || s.Profile != nil {
		t.Fatal("unknown capacity fabricated", s)
	}
	if validNetworkLimit(math.NaN()) || validNetworkLimit(math.Inf(1)) {
		t.Fatal("nonfinite capacity accepted")
	}
}
