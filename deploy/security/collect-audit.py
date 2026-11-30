#!/usr/bin/env python3
"""Incremental, bounded import of sanitized HAProxy events into the portal database."""

import gzip
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import sqlite3
import time

PATTERN = re.compile(
    r"portal_audit site=1 at=(\d+) ip=([\da-fA-F:.]+) kind=(visit|request|probe) route=([/\w-]+) status=(\d{3}) method=(GET|HEAD|POST|PUT|DELETE|PATCH|OPTIONS)\s*$"
)
AUTH = re.compile(
    r"^(\d{4}/\d{2}/\d{2} \d{2}:\d{2}:\d{2}) portal_security event=(login_failed|global_throttle) ip=([\da-fA-F:.]+)$"
)


def parse(line):
    m = PATTERN.search(line)
    if not m:
        return None
    at, ip, kind, route, status, method = m.groups()
    try:
        ip = str(ipaddress.ip_address(ip))
    except ValueError:
        return None
    if route == "portal-login-api":
        return None  # application records exact authentication outcome
    if kind == "request":
        if int(status) < 400:
            return None
        kind = "request_rejected"  # HTTP errors are visible, never automatically classified as attacks
    return int(at), kind, ip, route, method, int(status)


def collect(db_path, log_path, state_path):
    db = sqlite3.connect(db_path, timeout=10)
    try:
        db.execute("SELECT id FROM audit_events LIMIT 1")
        try:
            state = json.loads(Path(state_path).read_text())
        except (FileNotFoundError, ValueError):
            state = {}
        p = Path(log_path)
        if not p.exists():
            return
        # Process the previous inode first after rename-based rotation.
        candidates = [p.with_name(p.name + ".1"), p]
        for file in candidates:
            if not file.exists():
                continue
            st = file.stat()
            identity = str(st.st_ino)
            offset = state.get(identity, 0)
            if offset > st.st_size:
                offset = 0
            with file.open("rb") as stream:
                stream.seek(offset)
                count = 0
                while count < 20000:
                    start = stream.tell()
                    line = stream.readline(4096)
                    if not line:
                        break
                    if not line.endswith(b"\n"):
                        stream.seek(start)
                        break
                    count += 1
                    event = parse(line.decode("utf8", "replace"))
                    if event:
                        source = f"edge:{identity}:{start}"
                        db.execute(
                            "INSERT OR IGNORE INTO audit_events(source,at,kind,ip,route,method,status) VALUES(?,?,?,?,?,?,?)",
                            (source, *event),
                        )
                    if count % 500 == 0:
                        db.commit()
                state[identity] = stream.tell()
            db.commit()
        now = int(time.time())
        db.execute(
            "INSERT OR REPLACE INTO audit_meta VALUES('collectorAt',?)", (str(now),)
        )
        db.execute(
            "INSERT OR IGNORE INTO audit_meta VALUES('startedAt',?)", (str(now),)
        )
        if not db.execute(
            "SELECT 1 FROM audit_meta WHERE key='legacyAuthImported'"
        ).fetchone():
            from datetime import datetime, timezone

            logdir = Path(db_path).parent / "security"
            seen = {}
            enabled = db.execute(
                "SELECT value FROM audit_meta WHERE key='enabledAt'"
            ).fetchone()
            cutoff = int(enabled[0]) if enabled else now
            for auth in sorted(logdir.glob("auth.log*")):
                opener = gzip.open if auth.suffix == ".gz" else open
                with opener(auth, "rt", encoding="utf8", errors="replace") as stream:
                    for line in stream:
                        m = AUTH.fullmatch(line.strip())
                        if not m:
                            continue
                        stamp, kind, ip = m.groups()
                        at = int(
                            datetime.strptime(stamp, "%Y/%m/%d %H:%M:%S")
                            .replace(tzinfo=timezone.utc)
                            .timestamp()
                        )
                        if at < now - 30 * 86400 or at >= cutoff:
                            continue
                        ip = str(ipaddress.ip_address(ip))
                        key = hashlib.sha256(line.encode()).hexdigest()
                        seen[key] = seen.get(key, 0) + 1
                        db.execute(
                            "INSERT OR IGNORE INTO audit_events(source,at,kind,ip) VALUES(?,?,?,?)",
                            (f"legacy:{key}:{seen[key]}", at, kind, ip),
                        )
            db.execute(
                "INSERT INTO audit_meta VALUES('legacyAuthImported',?)", (str(now),)
            )
        db.execute("DELETE FROM audit_events WHERE at<?", (now - 30 * 86400,))
        db.execute(
            "DELETE FROM audit_events WHERE id <= coalesce((SELECT id FROM audit_events ORDER BY id DESC LIMIT 1 OFFSET 200000),0)"
        )
        db.commit()
        active = {str(f.stat().st_ino) for f in candidates if f.exists()}
        saved = {k: v for k, v in state.items() if k in active}
        temp = Path(state_path + ".tmp")
        temp.write_text(json.dumps(saved))
        temp.chmod(0o600)
        os.replace(temp, state_path)
    finally:
        db.close()


if __name__ == "__main__":
    collect(
        "/var/lib/docker/volumes/personal-ai-portal_portal-data/_data/portal.db",
        "/var/log/portal-audit.log",
        "/var/lib/personal-ai-portal-security/audit-cursor.json",
    )
