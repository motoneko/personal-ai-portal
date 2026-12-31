"""Passive origin samples. Socket identifiers never leave this process."""

import http.client
import ipaddress
from pathlib import Path
import re
import statistics
import subprocess
import time

RANGES = Path("/etc/haproxy/portal-cloudflare.lst")


def cdn_counters():
    networks = [
        ipaddress.ip_network(line.split("#")[0].strip())
        for line in RANGES.read_text().splitlines()
        if line.split("#")[0].strip()
    ]
    if not networks:
        raise ValueError("no trusted ranges")
    # Filter in the kernel. Do not enumerate unrelated direct connections.
    targets = " or ".join(f"dst {net}" for net in networks)
    lines = subprocess.check_output(
        [
            "/usr/bin/ss",
            "-HtinOe",
            "state",
            "established",
            f"sport = :443 and ( {targets} )",
        ],
        timeout=1,
        text=True,
        stderr=subprocess.DEVNULL,
    )
    sockets = {}
    for line in lines.splitlines():
        fields = dict(item.split(":", 1) for item in line.split() if ":" in item)
        if "sk" not in fields:
            continue
        rtt = fields.get("rtt", "0").split("/")[0]
        sockets[fields["sk"]] = (
            round(float(rtt) * 1000),
            int(fields.get("bytes_received", "0")),
            int(fields.get("bytes_sent", "0")),
            int(fields.get("retrans", "0").split("/")[-1]),
        )
    return sockets


def tunnel_counters():
    conn = http.client.HTTPConnection("127.0.0.1", 20241, timeout=1)
    try:
        conn.request("GET", "/metrics")
        response = conn.getresponse()
        data = response.read(524289)
        if response.status != 200 or len(data) > 524288:
            raise ValueError("metrics unavailable")
        return parse_tunnel(data.decode())
    finally:
        conn.close()


def parse_tunnel(text):
    active, samples, meta = {}, {}, {}
    for line in text.splitlines():
        if not line.startswith(
            ("quic_client_", "cloudflared_tunnel_", "process_start_time_seconds ")
        ):
            continue
        field, value = line.rsplit(" ", 1)
        metric = field.split("{")[0]
        if metric == "cloudflared_tunnel_server_locations" and float(value) == 1:
            index = re.search(r'connection_id="(\d+)"', field)
            name = re.search(r'edge_location="([a-z]{3}\d{1,3})"', field)
            if index and name:
                active[index[1]] = name[1].upper()
        elif metric in (
            "quic_client_smoothed_rtt",
            "quic_client_sent_bytes",
            "quic_client_receive_bytes",
            "quic_client_lost_packets",
        ):
            index = re.search(r'conn_index="(\d+)"', field)
            if index:
                point = samples.setdefault(index[1], {})
                point[metric] = point.get(metric, 0) + int(float(value))
        elif metric in (
            "process_start_time_seconds",
            "cloudflared_tunnel_ha_connections",
            "quic_client_total_connections",
        ):
            meta[metric] = float(value)
    count = int(meta["cloudflared_tunnel_ha_connections"])
    if len(active) != count:
        raise ValueError("incomplete tunnel sample")
    sockets = {}
    for index, name in active.items():
        point = samples[index]
        key = (
            index,
            name,
            meta["process_start_time_seconds"],
            meta["quic_client_total_connections"],
        )
        sockets[key] = (
            point.get("quic_client_smoothed_rtt", 0) * 1000,
            point["quic_client_receive_bytes"],
            point["quic_client_sent_bytes"],
            point.get("quic_client_lost_packets", 0),
        )
    return sockets


def summary(current, previous, elapsed):
    out = {"count": len(current)}
    rtts = [row[0] for row in current.values() if row[0] > 0]
    if rtts:
        out.update(medianUs=round(statistics.median(rtts)), peakUs=max(rtts))
    if not 5 <= elapsed <= 20:
        return out
    deltas = []
    for key, value in current.items():
        if key in previous:
            diff = [x - y for x, y in zip(value[1:], previous[key][1:])]
            if min(diff) >= 0:
                deltas.append(diff)
    if deltas:
        rx, tx, events = map(sum, zip(*deltas))
        out.update(
            sampled=len(deltas),
            rx=round(rx / elapsed),
            tx=round(tx / elapsed),
            events=events,
        )
    return out


class OriginMonitor:
    def __init__(self):
        self.last = {}

    def sample(self):
        result = {}
        for key, collect in (("cdn", cdn_counters), ("tunnel", tunnel_counters)):
            try:
                current = collect()
                now = time.monotonic()
                before, previous = self.last.get(key, (now, {}))
                result[key] = summary(current, previous, now - before)
                if key == "tunnel":
                    result[key]["sites"] = sorted(k[1] for k in current)
                self.last[key] = (now, current)
            except (
                OSError,
                ValueError,
                KeyError,
                OverflowError,
                subprocess.SubprocessError,
                http.client.HTTPException,
            ):
                self.last.pop(key, None)
        return result
