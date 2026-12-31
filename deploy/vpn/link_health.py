"""Independent, low-rate link monitor. Only numeric snapshots enter the portal."""

import concurrent.futures
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import time

from origin_metrics import OriginMonitor
from link_probe import HANDSHAKES, NODES, check

RANGES = {"1h": (60, 60), "24h": (900, 96), "7d": (7200, 84), "30d": (21600, 120)}
ENA = {"pps": "pps", "rx": "bw_in", "tx": "bw_out", "ct": "conntrack"}
COUNTERS = (*ENA, "retrans", "segments", "high", "throttle", "rxError", "listenDrop")
CGROUP = Path("/sys/fs/cgroup/system.slice/qizhan-extra-proxies.service")
INBOX = Path("/var/lib/qizhan-link-inbox/client.json")


def metrics(iface):
    raw = {}
    for name, prefix in (("snmp", "Tcp:"), ("netstat", "TcpExt:"), ("snmp", "Udp:")):
        lines = [
            line.split()[1:]
            for line in Path("/proc/net", name).read_text().splitlines()
            if line.startswith(prefix)
        ]
        fields = dict(zip(*lines))
        for key, label in (
            ("RetransSegs", "retrans"),
            ("OutSegs", "segments"),
            ("RcvbufErrors", "rxError"),
            ("ListenDrops", "listenDrop"),
        ):
            if key in fields:
                raw[label] = int(fields[key])
    cpu = list(map(int, Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    raw.update(ticks=sum(cpu), idle=cpu[3] + cpu[4])
    mem = Path("/proc/meminfo").read_text()
    raw["available"] = int(re.search(r"MemAvailable:\s+(\d+)", mem)[1]) // 1024
    try:
        output = subprocess.check_output(
            ["/usr/sbin/ethtool", "-S", iface],
            text=True,
            stderr=subprocess.DEVNULL,
            timeout=2,
        )
        stats = dict(re.findall(r"(\w+)_allowance_exceeded:\s+(\d+)", output))
        raw.update({k: int(stats[v]) for k, v in ENA.items() if v in stats})
    except (OSError, subprocess.SubprocessError):
        pass  # A missing driver is not proof of zero over-limit traffic.
    try:
        events = dict(
            line.split() for line in (CGROUP / "memory.events").read_text().splitlines()
        )
        raw["memory"] = int((CGROUP / "memory.current").read_text()) // 1048576
        raw["high"] = int(events["high"])
        if "sock_throttled" in events:
            raw["throttle"] = int(events["sock_throttled"])
    except OSError:
        pass
    return raw


def delta(before, now):
    result = {k: now[k] for k in ("available", "memory") if k in now}
    if before:
        for k in COUNTERS:
            if k in before and k in now and now[k] >= before[k]:
                result[k] = now[k] - before[k]
        ticks = now["ticks"] - before["ticks"]
        if ticks > 0:
            result["cpu"] = max(
                0, min(100, round(100 * (1 - (now["idle"] - before["idle"]) / ticks)))
            )
    return result


def client_rows(inbox, since, now):
    try:
        with inbox.open("rb") as f:
            data = json.loads(f.read(192 * 1024 + 1))
    except (OSError, ValueError, RecursionError):
        return
    if not isinstance(data, list) or len(data) > 720:
        return
    for row in data:
        if not isinstance(row, dict):
            continue
        ts = row.get("at")
        if type(ts) is not int or not max(since, now - 86400) < ts <= now:
            continue
        if not set(HANDSHAKES).issubset(row) or set(row) - {"at", *HANDSHAKES, *NODES}:
            continue
        vals = {k: v for k, v in row.items() if k != "at"}
        if all(type(x) is int and -1 <= x <= 30000 for x in vals.values()):
            yield ts, vals
            since = ts


class History:
    def __init__(self, db):
        self.db = db
        db.executescript("""
            CREATE TABLE IF NOT EXISTS history (
                width INTEGER, at INTEGER, payload TEXT NOT NULL, PRIMARY KEY(width,at)
            );
            CREATE TABLE IF NOT EXISTS latest (source TEXT PRIMARY KEY, at INTEGER);
        """)

    def last(self, source):
        row = self.db.execute(
            "SELECT at FROM latest WHERE source=?", (source,)
        ).fetchone()
        return row[0] if row else 0

    def add(self, ts, source, vals, now):
        if ts <= self.last(source):
            return
        for width, count in RANGES.values():
            at = ts // width * width
            if at < (now // width - count + 1) * width:
                continue
            old = self.db.execute(
                "SELECT payload FROM history WHERE width=? AND at=?", (width, at)
            ).fetchone()
            slot = (
                json.loads(old[0]) if old else {"at": at, "metrics": {}, "checks": {}}
            )
            if source == "metrics":
                m = slot["metrics"]
                for key, value in vals.items():
                    if key in ("memory", "cpu"):
                        m[key] = max(m.get(key, 0), value)
                    elif key == "available":
                        m[key] = min(m.get(key, value), value)
                    else:
                        m[key] = m.get(key, 0) + value
                m["samples"] = m.get("samples", 0) + 1
            else:
                for key, ms in vals.items():
                    a = slot["checks"].setdefault(source + "_" + key, [0, 0, 0])
                    a[1] += 1
                    if ms >= 0:
                        a[0] += 1
                        a[2] += ms
                        peaks = slot.setdefault("peaks", {})
                        probe = source + "_" + key
                        peaks[probe] = max(peaks.get(probe, 0), ms)
            self.db.execute(
                "INSERT OR REPLACE INTO history VALUES (?,?,?)",
                (width, at, json.dumps(slot)),
            )
        self.db.execute("INSERT OR REPLACE INTO latest VALUES (?,?)", (source, ts))

    def publish(self, root, now, live, origin=None):
        for name, (width, count) in RANGES.items():
            first = (now // width - count + 1) * width
            self.db.execute(
                "DELETE FROM history WHERE width=? AND (at<? OR at>?)",
                (width, first, now),
            )
            rows = self.db.execute(
                "SELECT payload FROM history WHERE width=? ORDER BY at", (width,)
            )
            meta = {
                "at": now,
                "width": width,
                "live": live,
                "origin": origin,
                "clientAt": self.last("client"),
                "hostAt": self.last("host"),
            }
            # Existing buckets are already serialized. Rename keeps concurrent readers atomic.
            text = (
                json.dumps(meta)[:-1]
                + ',"bins":['
                + ",".join(row[0] for row in rows)
                + "]}"
            )
            tmp = root / ("." + name)
            tmp.write_text(text)
            tmp.chmod(0o640)
            tmp.replace(root / (name + ".json"))


def main():
    db = sqlite3.connect(Path(os.environ["STATE_DIRECTORY"]) / "history.db")
    out = Path(os.environ["RUNTIME_DIRECTORY"])
    history = History(db)
    origins = OriginMonitor()
    before, last_tick, future, started = None, 0, None, 0
    pool = concurrent.futures.ThreadPoolExecutor(1)
    while True:
        tick = time.monotonic()
        now = int(time.time())
        if future and future.done():
            with db:
                history.add(started, "host", future.result(), now)
            future = None
        if not future and now - history.last("host") >= 120:
            started = now
            future = pool.submit(check, os.environ["LINK_IP"], os.environ["LINK_HOST"])
        current = metrics(os.environ["LINK_NIC"])
        live = delta(before if 5 <= tick - last_tick <= 20 else None, current)
        origin = origins.sample()
        before, last_tick = current, tick
        with db:
            history.add(now, "metrics", live, now)
            for ts, checks in client_rows(INBOX, history.last("client"), now):
                history.add(ts, "client", checks, now)
            history.publish(out, now, live, origin)
        time.sleep(max(0.5, 10 - (time.monotonic() - tick)))


if __name__ == "__main__":
    main()
