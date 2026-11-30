#!/usr/bin/env python3
"""Gate website routes at the portal, preserving the independent /v1 API and transport routes."""
from pathlib import Path
import re
import subprocess
import sys


def configure(text):
    count = 0
    def block(match):
        nonlocal count
        source = match.group(0)
        old = 'use_backend personal_ai_portal if sub2api_host portal_path'
        new = 'use_backend personal_ai_portal if sub2api_host !sub2api_api_path'
        if new in source:
            if 'acl sub2api_api_path path /v1' not in source or 'acl sub2api_api_path path_beg /v1/' not in source:
                raise ValueError('Private route is missing its API exclusion')
            count += 1
            return source
        if old not in source:
            return source
        if 'use_backend sub2api_app if sub2api_host' not in source:
            raise ValueError('Original upstream API backend is missing')
        count += 1
        return source.replace(old, 'acl sub2api_api_path path /v1\n    acl sub2api_api_path path_beg /v1/\n    ' + new)
    result = re.sub(r'^frontend .*?(?=^(?:frontend|backend|listen) |\Z)', block, text, flags=re.M | re.S)
    if not count:
        raise ValueError('No existing portal frontend found')
    return result


if __name__ == '__main__':
    path = Path(sys.argv[1] if len(sys.argv)>1 else '/etc/haproxy/haproxy.cfg')
    source = path.read_text(); updated = configure(source)
    if updated == source:
        print('Private site routes already configured'); sys.exit(0)
    backup = path.with_name(path.name + '.before-private-site')
    if backup.exists(): raise SystemExit('Existing backup: inspect release state before proceeding')
    backup.write_text(source); backup.chmod(0o600)
    try:
        path.write_text(updated)
        subprocess.run(['haproxy','-c','-f',str(path)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        subprocess.run(['systemctl','reload','haproxy'],check=True)
    except Exception:
        path.write_text(source)
        subprocess.run(['systemctl','reload','haproxy'],check=False)
        raise SystemExit('Proxy validation/reload failed; previous configuration restored')
    print('Private website routing enabled; /v1 and existing transport routes preserved')
