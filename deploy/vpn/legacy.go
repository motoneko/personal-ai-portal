package main

// Old WebSockets survive HAProxy graceful reloads. Observe only the dedicated
// loopback backend sockets while they drain, never the shared HTTP/443 listener.
// No address, TCP RTT or retransmit value on this hop identifies the user.
import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"os/exec"
	"strconv"
	"strings"
	"time"
)

func passive(ctx context.Context, standby bool) ([]flow, error) {
	ports := "( sport = :10000 or sport = :10080 or sport = :10081 or sport = :8388"
	if standby {
		ports += " or sport = :8443"
	}
	ctx, stop := context.WithTimeout(ctx, time.Second)
	defer stop()
	data, err := exec.CommandContext(ctx, "/usr/bin/ss", "-Hntie", "state", "established", ports+" )").Output()
	if err != nil {
		return nil, err
	}
	return parseLegacy(string(data), standby), nil
}

func parseLegacy(text string, standby bool) []flow {
	var out []flow
	lines := strings.Split(text, "\n")
	for i := 0; i+1 < len(lines); i++ {
		parts := strings.Fields(lines[i])
		if len(parts) < 5 || !strings.HasPrefix(lines[i+1], "\t") {
			continue
		}
		host, p, err := net.SplitHostPort(parts[2])
		if err != nil {
			continue
		}
		proto := map[string]string{"10000": "VLESS", "10080": "Shadowsocks", "10081": "VMess", "8388": "Shadowsocks"}[p]
		route, src := "legacy", ""
		if standby && p == "8443" && strings.Contains(lines[i], "qizhan-extra-proxies.service") {
			proto = "AnyTLS"
			addr, _, _ := net.SplitHostPort(parts[3])
			src = ipString(addr)
		} else if host != "127.0.0.1" || proto == "" {
			continue
		}
		var ino string
		for _, part := range parts[4:] {
			if strings.HasPrefix(part, "ino:") {
				ino = strings.TrimPrefix(part, "ino:")
			}
		}
		if ino == "" || ino == "0" {
			continue
		}
		hash := sha256.Sum256([]byte(ino + "/" + p + "/" + parts[3]))
		f := flow{ID: "drain-" + hex.EncodeToString(hash[:12]), Protocol: proto, Network: "tcp", Route: route, Source: src}
		for _, part := range strings.Fields(lines[i+1]) {
			name, value, _ := strings.Cut(part, ":")
			switch name {
			case "bytes_received":
				f.Upload, _ = strconv.ParseUint(value, 10, 64)
			case "bytes_acked":
				f.Download, _ = strconv.ParseUint(value, 10, 64)
			}
		}
		if f.Upload+f.Download > 0 {
			out = append(out, f)
		}
	}
	return out
}
