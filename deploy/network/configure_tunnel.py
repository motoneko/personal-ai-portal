#!/usr/bin/env python3
"""Give cloudflared a plain-HTTP VPN-only listener without weakening PROXY ingress."""
from pathlib import Path
import argparse
import datetime
import re
import shutil
import subprocess

MARKER = '# dedicated cloudflared VPN ingress v1'


def section(source, kind, name):
    pattern = rf'^{kind} {name}\n.*?(?=^(?:frontend|backend|listen|defaults|global)\b|\Z)'
    matches = list(re.finditer(pattern, source, re.M | re.S))
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one {kind} {name}')
    return matches[0]


def replace_once(source, before, after):
    if source.count(before) != 1:
        raise ValueError('Unexpected listener topology; no changes made')
    return source.replace(before, after, 1)


def transform(source):
    if MARKER in source:
        for needle in ['bind 127.0.0.1:9081 accept-proxy',
                       'server http 127.0.0.1:9081 check send-proxy-v2',
                       'frontend cloudflared_vpn\n    bind 127.0.0.1:9080\n']:
            if source.count(needle) != 1:
                raise ValueError('Existing tunnel migration is inconsistent')
        return source
    if re.search(r'127\.0\.0\.1:9081\b', source):
        raise ValueError('Port 9081 already configured; review manually')
    frontend = section(source, 'frontend', 'private_http').group()
    backend = section(source, 'backend', 'local_clear_http').group()
    acls = []
    for name in ['ss_ws_path', 'vless_path', 'websocket']:
        found = [line for line in frontend.splitlines() if line.strip().startswith('acl '+name+' ')]
        if len(found) != 1:
            raise ValueError('Missing or ambiguous WebSocket ACL: '+name)
        acls.append(found[0])
    for name in ['ss_websocket', 'xray_vless', 'reject_http']:
        section(source, 'backend', name)
    updated_frontend = replace_once(frontend, '    bind 127.0.0.1:9080 accept-proxy\n',
                                    '    bind 127.0.0.1:9081 accept-proxy\n')
    updated_backend = replace_once(backend, '    server http 127.0.0.1:9080 check send-proxy-v2\n',
                                   '    server http 127.0.0.1:9081 check send-proxy-v2\n')
    updated = source.replace(frontend, updated_frontend, 1).replace(backend, updated_backend, 1)
    return updated.rstrip() + '\n\n' + MARKER + '''
frontend cloudflared_vpn
    bind 127.0.0.1:9080
    mode http
    timeout client 1h
    acl tunnel_host hdr(host) -i tunnel.996cjz.com tunnel.996cjz.com:443
''' + '\n'.join(acls) + '''
    use_backend ss_websocket if tunnel_host ss_ws_path websocket
    use_backend xray_vless if tunnel_host vless_path websocket
    default_backend reject_http
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('path', nargs='?', default='/etc/haproxy/haproxy.cfg')
    parser.add_argument('--check', action='store_true', help='Validate a staged config without changing production')
    args = parser.parse_args()
    path = Path(args.path)
    source = path.read_text()
    updated = transform(source)
    if updated == source:
        print('Tunnel ingress already configured')
        return
    staged = path.with_name(path.name+'.tunnel-staged')
    try:
        shutil.copy2(path, staged)
        staged.write_text(updated)
        subprocess.run(['haproxy', '-c', '-f', str(staged)], check=True)
        if args.check:
            print('Tunnel ingress candidate validated; production unchanged')
            return
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ')
        backup = path.with_name(path.name+'.bak-tunnel-'+stamp)
        shutil.copy2(path, backup)
        try:
            staged.replace(path)
            subprocess.run(['systemctl', 'reload', 'haproxy'], check=True)
        except Exception:
            shutil.copy2(backup, path)
            subprocess.run(['systemctl', 'reload', 'haproxy'], check=False)
            raise
        print('Tunnel ingress configured with graceful reload. Backup:', backup)
    finally:
        staged.unlink(missing_ok=True)


if __name__ == '__main__':
    main()
