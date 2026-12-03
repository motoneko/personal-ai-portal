#!/usr/bin/env python3
"""Add only the Translation route to existing portal ACLs; preserve every other route."""
from pathlib import Path
import subprocess
import sys


def add_route(text):
    lines = text.splitlines(keepends=True)
    found = set()
    for i, line in enumerate(lines):
        fields = line.split()
        if len(fields) >= 3 and fields[:2] == ['acl', 'portal_path']:
            kind = fields[2]
            if kind not in ('path', 'path_beg'):
                continue
            found.add(kind)
            token = '/translate' if kind == 'path' else '/translate/'
            if token not in fields[3:]:
                # Preserve comment position, if present.
                body, sep, comment = line.rstrip('\r\n').partition('#')
                lines[i] = body.rstrip() + ' ' + token + (' #' + comment if sep else '') + '\n'
    if found != {'path', 'path_beg'}:
        raise ValueError('Expected existing portal path and path_beg ACLs')
    return ''.join(lines)


if __name__ == '__main__':
    path = Path(sys.argv[1] if len(sys.argv) > 1 else '/etc/haproxy/haproxy.cfg')
    old = path.read_text()
    new = add_route(old)
    if old == new:
        print('Translation route already configured')
        sys.exit(0)
    backup = path.with_name(path.name + '.before-translate')
    if backup.exists():
        raise SystemExit('Backup already exists; inspect before replacing it')
    backup.write_text(old)
    try:
        path.write_text(new)
        subprocess.run(['haproxy', '-c', '-f', str(path)], check=True)
        subprocess.run(['systemctl', 'reload', 'haproxy'], check=True)
    except Exception:
        path.write_text(old)
        subprocess.run(['systemctl', 'reload', 'haproxy'], check=False)
        raise
