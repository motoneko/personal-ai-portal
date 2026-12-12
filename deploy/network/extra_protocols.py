"""Build the optional sing-box service and HAProxy routes without changing existing nodes."""
import re

from subscription_server import extra_proxies


def server_config(deployment, certificate):
    extra_proxies(deployment, '192.0.2.1')  # Validate the subscription/server contract.
    extra = deployment['extra_protocols']
    tls = {'enabled': True, 'certificate_path': certificate, 'key_path': certificate}
    inbounds = []
    for protocol in ['vmess', 'anytls', 'hysteria2']:
        spec = extra.get(protocol)
        if not spec or not spec.get('enabled', True):
            continue
        if protocol == 'vmess':
            inbounds.append({
                'type': 'vmess', 'tag': 'vmess-ws', 'listen': '127.0.0.1',
                'listen_port': 10081, 'users': [{'uuid': spec['uuid']}],
                'transport': {'type': 'ws', 'path': spec['path']},
            })
        else:
            inbounds.append({
                'type': protocol, 'tag': protocol, 'listen': '::',
                'listen_port': spec['port'],
                'users': [{'name': 'private', 'password': spec['password']}],
                'tls': dict(tls),
            })
    return {
        'log': {'level': 'error', 'timestamp': True},
        'dns': {'servers': [{'type': 'local', 'tag': 'local'}]},
        'inbounds': inbounds,
        'outbounds': [{'type': 'direct', 'tag': 'direct'}],
        'route': {
            'default_domain_resolver': 'local', 'final': 'direct',
            'rules': [{'action': 'resolve'}, {'ip_is_private': True, 'action': 'reject'}],
        },
    }


def haproxy_config(current, deployment):
    extra_proxies(deployment, '192.0.2.1')
    vmess = deployment.get('extra_protocols', {}).get('vmess')
    if not vmess or not vmess.get('enabled', True):
        return current
    if 'backend qizhan_vmess' in current:
        raise ValueError('VMess routes already installed; review before reconfiguring')
    parts = re.split(r'(?m)^(?=(?:global|defaults|frontend|backend|listen|resolvers|userlist|peers)\b)', current)
    found = set()
    targets = {'frontend private_https', 'frontend private_http', 'frontend cloudflared_vpn'}
    for i, part in enumerate(parts):
        if not part.strip():
            continue
        name = part.splitlines()[0].strip()
        if name not in targets:
            continue
        if 'mode http' not in part or not re.search(r'(?m)^\s+acl websocket\b', part):
            raise ValueError('Expected existing HTTP/WebSocket frontend')
        marker = re.search(r'(?m)^    use_backend ', part)
        if not marker:
            raise ValueError('Expected existing backend routing')
        host = 'tunnel_host ' if name == 'frontend cloudflared_vpn' else ''
        insert = (f"    acl qizhan_vmess_path path -i {vmess['path']}\n"
                  f'    use_backend qizhan_vmess if {host}qizhan_vmess_path websocket\n')
        parts[i] = part[:marker.start()] + insert + part[marker.start():]
        found.add(name)
    if found != targets:
        raise ValueError('Expected HTTPS, clear HTTP and Tunnel frontends')
    return ''.join(parts).rstrip() + '''

backend qizhan_vmess
    mode http
    timeout tunnel 1h
    server vmess 127.0.0.1:10081 check
'''
