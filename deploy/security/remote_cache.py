#!/usr/bin/env python3
"""Permit authenticated revalidation while preserving private HTML/API no-store."""
from pathlib import Path
import datetime
import subprocess
import sys


def patch(text):
    old = 'unless { res.hdr(X-Portal-Cache) -m str immutable }'
    new = 'unless { res.hdr(X-Portal-Cache) -m str immutable revalidate }'
    lines = text.splitlines(keepends=True)
    found = 0
    for i, line in enumerate(lines):
        if 'http-response set-header Cache-Control "no-store"' in line:
            if old not in line and new not in line:
                raise ValueError('Unexpected cache rule; review before changing')
            lines[i] = line.replace(old, new)
            found += 1
    if found != 3:
        raise ValueError('Expected three existing HTTP cache rules')
    return ''.join(lines)


if __name__ == '__main__':
    path = Path(sys.argv[1] if len(sys.argv) > 1 else '/etc/haproxy/haproxy.cfg')
    old = path.read_text()
    new = patch(old)
    if new == old:
        print('Authenticated asset revalidation already configured')
        raise SystemExit(0)
    backup = path.with_name(path.name + '.before-remote-cache-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    backup.write_text(old)
    backup.chmod(0o600)
    try:
        path.write_text(new)
        subprocess.run(['haproxy', '-c', '-f', str(path)], check=True)
        subprocess.run(['systemctl', 'reload', 'haproxy'], check=True)
    except Exception:
        path.write_text(old)
        subprocess.run(['systemctl', 'reload', 'haproxy'], check=False)
        raise
    print('Applied; rollback config:', backup)
