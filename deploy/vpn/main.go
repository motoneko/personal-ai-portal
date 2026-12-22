package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const controller = "http://127.0.0.1:16109/connections"

var uuid = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
var domain = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,253}$")
var protocols = map[string]string{
	"vless/vless-ws": "VLESS", "shadowsocks/ss-ws": "Shadowsocks", "vmess/vmess-ws-raw": "VMess",
	"anytls/anytls": "AnyTLS", "hysteria2/hysteria2": "Hysteria2", "shadowsocks/ss-tcp": "Shadowsocks",
}

type tracked struct {
	ID               string
	Upload, Download uint64
	Start            time.Time
	Metadata         struct {
		Type, Network, Host, SourceIP, SourcePort, DestinationIP, DestinationPort string
	}
}
type flow struct {
	ID        string    `json:"id"`
	Protocol  string    `json:"protocol"`
	Route     string    `json:"route"`
	Network   string    `json:"network"`
	Entry     string    `json:"entry"`
	Source    string    `json:"source"`
	Target    string    `json:"target"`
	IP        string    `json:"ip"`
	Port      int       `json:"port"`
	Upload    uint64    `json:"upload"`
	Download  uint64    `json:"download"`
	Up        *float64  `json:"up"`
	Down      *float64  `json:"down"`
	Start     time.Time `json:"start"`
	Datagram  *receipt  `json:"datagram,omitempty"`
	Probe     bool      `json:"probe,omitempty"`
	Heartbeat *quality  `json:"heartbeat,omitempty"`
}
type snapshot struct {
	Limited bool      `json:"limited,omitempty"`
	At      time.Time `json:"at"`
	Rows    []flow    `json:"rows"`
}
type monitor struct {
	experiments [lanes]experiment
	bridge      *bridge
	client      *http.Client
	secret      string
	mu          sync.Mutex
	last        snapshot
}

func ipString(value string) string {
	if ip, e := netip.ParseAddr(value); e == nil && !ip.IsLoopback() {
		return ip.Unmap().String()
	}
	return ""
}
func rate(n, prev uint64, d time.Duration) *float64 {
	if d <= 0 || d > 8*time.Second || n < prev {
		return nil
	}
	v := float64(n-prev) / d.Seconds()
	return &v
}
func (m *monitor) measure(rows []tracked, now time.Time) snapshot {
	previous := make(map[string]flow, len(m.last.Rows))
	for _, f := range m.last.Rows {
		previous[f.ID] = f
	}
	result := snapshot{At: now, Rows: make([]flow, 0, len(rows))}
	probeCount := map[string]int{}
	for _, row := range rows {
		if row.Metadata.Network == "udp" && row.Metadata.DestinationIP == "127.0.0.1" {
			probeCount[row.Metadata.DestinationPort]++
		}
	}
	for _, row := range rows {
		meta := row.Metadata
		protocol := protocols[meta.Type]
		if protocol == "" || !uuid.MatchString(row.ID) {
			continue
		}
		port, _ := strconv.Atoi(meta.DestinationPort)
		f := flow{ID: row.ID, Protocol: protocol, Network: meta.Network, Route: "direct", Source: ipString(meta.SourceIP), Entry: m.bridge.entry, IP: ipString(meta.DestinationIP), Port: port, Upload: row.Upload, Download: row.Download, Start: row.Start}
		if meta.Network == "udp" && meta.DestinationIP == "127.0.0.1" && port >= firstProbe && port < firstProbe+lanes {
			f.Probe = true
			if probeCount[meta.DestinationPort] == 1 {
				f.Datagram = m.experiments[port-firstProbe].read(row.Start, now)
			}
		}
		if domain.MatchString(meta.Host) {
			f.Target = strings.ToLower(strings.TrimSuffix(meta.Host, "."))
		}
		if _, e := netip.ParseAddr(f.Target); e == nil {
			f.Target = ""
		}
		if prev, ok := previous[row.ID]; ok && prev.Start.Equal(row.Start) {
			d := now.Sub(m.last.At)
			f.Up = rate(f.Upload, prev.Upload, d)
			f.Down = rate(f.Download, prev.Download, d)
		}
		_, tag, _ := strings.Cut(meta.Type, "/")
		if tag == "ss-tcp" {
			f.Entry = ""
		}
		if strings.Contains(tag, "-ws") {
			f.Route = "unknown"
			f.Entry = ""
			if v, ok := m.bridge.links.Load(tag + ":" + meta.SourcePort); ok {
				l := v.(*link)
				if !row.Start.Before(l.opened.Add(-time.Second)) {
					f.Source = l.source
					f.Entry = l.entry
					f.Route = l.route
					q := l.snapshot(now)
					f.Heartbeat = &q
				}
			}
		}
		result.Rows = append(result.Rows, f)
	}
	return result
}
func (m *monitor) combine(ctx context.Context, rows []tracked, limited bool) (snapshot, error) {
	legacy, err := passive(ctx, limited)
	if err != nil && limited {
		return snapshot{}, err
	}
	now := time.Now()
	snap := m.measure(rows, now)
	snap.Limited = limited
	previous := make(map[string]flow)
	for _, row := range m.last.Rows {
		previous[row.ID] = row
	}
	for _, row := range legacy {
		if old, ok := previous[row.ID]; ok {
			row.Up = rate(row.Upload, old.Upload, now.Sub(m.last.At))
			row.Down = rate(row.Download, old.Download, now.Sub(m.last.At))
		}
		snap.Rows = append(snap.Rows, row)
	}
	m.last = snap
	return snap, nil
}
func (m *monitor) query(ctx context.Context, id string) (snapshot, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if id == "" && !m.last.At.IsZero() && time.Since(m.last.At) < 750*time.Millisecond {
		return m.last, nil
	}
	if os.Getenv("VPN_STANDBY") == "1" {
		if id != "" {
			return snapshot{}, errMissing
		}
		return m.combine(ctx, nil, true)
	}
	method, path := "GET", controller
	if id != "" {
		if !uuid.MatchString(id) || !slices.ContainsFunc(m.last.Rows, func(f flow) bool { return f.ID == id }) {
			return snapshot{}, errMissing
		}
		method, path = "DELETE", controller+"/"+id
	}
	req, err := http.NewRequestWithContext(ctx, method, path, nil)
	if err != nil {
		return snapshot{}, err
	}
	req.Header.Set("Authorization", "Bearer "+m.secret)
	response, err := m.client.Do(req)
	if err != nil && id == "" {
		return m.combine(ctx, nil, true)
	}
	if err != nil {
		return snapshot{}, err
	}
	defer response.Body.Close()
	if response.StatusCode == 404 {
		return snapshot{}, errMissing
	}
	if response.StatusCode >= 300 {
		return snapshot{}, errors.New("controller unavailable")
	}
	if id != "" {
		m.last = snapshot{}
		return snapshot{}, nil
	}
	var s struct{ Connections []tracked }
	err = json.NewDecoder(io.LimitReader(response.Body, 8<<20)).Decode(&s)
	if err != nil {
		return snapshot{}, err
	}
	return m.combine(ctx, s.Connections, false)
}

var errMissing = errors.New("inactive")

func (m *monitor) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	id := ""
	if r.Method == "DELETE" && strings.HasPrefix(r.URL.Path, "/connections/") {
		id = strings.TrimPrefix(r.URL.Path, "/connections/")
		if !uuid.MatchString(id) {
			w.WriteHeader(400)
			return
		}
	} else if r.Method != "GET" || r.URL.Path != "/connections" {
		w.WriteHeader(404)
		return
	}
	snap, err := m.query(r.Context(), id)
	if err == errMissing {
		w.WriteHeader(404)
		return
	}
	if err != nil {
		w.WriteHeader(503)
		return
	}
	if id != "" {
		w.WriteHeader(204)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(snap)
}
func main() {
	secret, err := os.ReadFile(filepath.Join(os.Getenv("CREDENTIALS_DIRECTORY"), "controller"))
	if err != nil || len(strings.TrimSpace(string(secret))) < 32 {
		log.Fatal("controller credential unavailable")
	}
	socket := os.Getenv("VPN_SOCKET")
	host := os.Getenv("VPN_ENTRY")
	if socket == "" || !domain.MatchString(host) {
		log.Fatal("missing socket or entry host")
	}
	b := &bridge{entry: host}
	mon := &monitor{bridge: b, secret: strings.TrimSpace(string(secret)), client: &http.Client{Timeout: 2 * time.Second, Transport: &http.Transport{MaxConnsPerHost: 2}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	if os.Getenv("VPN_STANDBY") != "1" {
		for i := range mon.experiments {
			if err := listenProbe(firstProbe+i, &mon.experiments[i]); err != nil {
				log.Fatal(err)
			}
		}
	}
	os.Remove(socket)
	listener, err := net.Listen("unix", socket)
	if err != nil {
		log.Fatal(err)
	}
	if err = os.Chmod(socket, 0660); err != nil {
		log.Fatal(err)
	}
	api := http.Server{Handler: mon, ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 4 * time.Second, IdleTimeout: 10 * time.Second}
	go func() { log.Fatal(api.Serve(listener)) }()
	if os.Getenv("VPN_STANDBY") == "1" {
		select {}
	}
	public := http.Server{Addr: "127.0.0.1:16100", Handler: b, ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 8192, IdleTimeout: 10 * time.Second}
	log.Fatal(public.ListenAndServe())
}
