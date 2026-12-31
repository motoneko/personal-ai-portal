#!/usr/bin/env python3
import base64
import http.server
import ipaddress
import os
import json
import pathlib
import re
import socket
import threading
import time
import urllib.parse
import uuid

PUBLIC_IP = '2406:da18:780:c800:e81b:45e0:9ec5:940c'
PUBLIC_PORT = 80
PUBLIC_IPV4 = '47.129.201.132'
DEPLOYMENT = pathlib.Path('/etc/x-ui/vpn-deployment.json')
SS_CONFIG = pathlib.Path('/etc/shadowsocks-libev/config.json')
ACME_ROOT = pathlib.Path('/var/www/acme/.well-known/acme-challenge')


# Only enable on deployments whose v6 listeners have been verified.
AUTO_CONFIG = pathlib.Path('/etc/qizhan/qizhan-auto.conf')
RELAY_HOSTS = ('sg.996cjz.com', 'tunnel.996cjz.com')
CF_V6 = ipaddress.IPv6Network('2606:4700::/32')
# The refresher replaces the entire snapshot, so requests never block on DNS.
relay_snapshot = {}


def resolve_relays(previous, now):
    result = {}
    used = set()
    for host in RELAY_HOSTS:
        try:
            records = socket.getaddrinfo(host, 443, socket.AF_INET6, socket.SOCK_STREAM)
            answers = sorted({ipaddress.IPv6Address(row[4][0]) for row in records})
        except (OSError, ValueError):
            answers = []
        valid = [str(addr) for addr in answers if addr in CF_V6]
        if valid:
            # Both hosts can have identical DNS answers. Spread the ingress
            # connections while keeping the original TLS name and WS Host.
            choice = next((addr for addr in valid if addr not in used), valid[0])
            result[host] = (choice, now)
        elif host in previous and now - previous[host][1] < 3600:
            result[host] = previous[host]
        if host in result:
            used.add(result[host][0])
    return result


def refresh_relays():
    global relay_snapshot
    while True:
        relay_snapshot = resolve_relays(relay_snapshot, time.monotonic())
        time.sleep(300 if len(relay_snapshot) == len(RELAY_HOSTS) else 30)


def additional_ipv6(direct, relays, public_ipv6):
    extra = []
    for p in direct:
        if p['type'] in ('vmess', 'anytls', 'hysteria2'):
            extra.append(dict(p, server=public_ipv6, name=p['name'].removesuffix('IPv4') + 'IPv6',
                              **{'ip-version': 'ipv6'}))
    now = time.monotonic()
    snapshot = relay_snapshot
    via_cf = []
    for p in relays:
        entry = snapshot.get(p['server'])
        if entry and now - entry[1] < 3600:
            via_cf.append(dict(p, server=entry[0], name=p['name'].removesuffix('IPv4') + 'IPv6',
                               **{'ip-version': 'ipv6'}))
    return extra, via_cf


def extra_proxies(deployment, public_ipv4):
    """Only advertise explicitly provisioned protocols; legacy profiles are unchanged."""
    extra = deployment.get('extra_protocols', {})
    proxies = []
    vmess = extra.get('vmess')
    if vmess and vmess.get('enabled', True):
        identity = str(uuid.UUID(vmess['uuid']))
        path = vmess['path']
        if not re.fullmatch(r'/[A-Za-z0-9/_-]+', path):
            raise ValueError('Invalid VMess WebSocket path')
        for label, server, host in [
            ('Direct', public_ipv4, 'sg.996cjz.com'),
            ('CDN', 'sg.996cjz.com', 'sg.996cjz.com'),
            ('CF-SG-Backbone', 'tunnel.996cjz.com', 'tunnel.996cjz.com'),
        ]:
            proxies.append({
                'name': f'🇸🇬 SG · {label}-VMess-WS-TLS-IPv4',
                'type': 'vmess', 'server': server, 'port': 443,
                'uuid': identity, 'alterId': 0, 'cipher': 'auto',
                'udp': True, 'network': 'ws', 'tls': True,
                'servername': host, 'ip-version': 'ipv4',
                'ws-opts': {'path': path, 'headers': {'Host': host}},
            })
    for protocol, label in [('anytls', 'AnyTLS'), ('hysteria2', 'Hysteria2')]:
        settings = extra.get(protocol)
        if not settings or not settings.get('enabled', True):
            continue
        port = settings['port']
        password = settings['password']
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError('Invalid extra protocol port')
        if not isinstance(password, str) or not password or any(ord(c) < 32 for c in password):
            raise ValueError('Invalid extra protocol password')
        proxies.append({
            'name': f'🇸🇬 SG · Direct-{label}-IPv4',
            'type': protocol, 'server': public_ipv4, 'port': port,
            'password': password, 'udp': True, 'sni': 'sg.996cjz.com',
            'skip-cert-verify': False, 'ip-version': 'ipv4',
        })
    return proxies


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    @staticmethod
    def endpoint_host(server):
        return f'[{server}]' if ':' in server and not server.startswith('[') else server

    @staticmethod
    def proxy_uri(proxy):
        name = urllib.parse.quote(proxy['name'], safe='')
        server = Handler.endpoint_host(proxy['server'])
        port = proxy['port']

        if proxy['type'] == 'vmess':
            ws = proxy.get('ws-opts', {})
            payload = {
                'v': '2', 'ps': proxy['name'], 'add': proxy['server'],
                'port': str(port), 'id': proxy['uuid'], 'aid': '0',
                'scy': proxy['cipher'], 'net': 'ws', 'type': 'none',
                'host': ws.get('headers', {}).get('Host', ''),
                'path': ws.get('path', '/'), 'tls': 'tls',
                'sni': proxy['servername'],
            }
            return 'vmess://' + base64.b64encode(json.dumps(payload, ensure_ascii=False).encode()).decode()

        if proxy['type'] in ('anytls', 'hysteria2'):
            auth = urllib.parse.quote(proxy['password'], safe='')
            query = urllib.parse.urlencode({'sni': proxy['sni'], 'insecure': '0'})
            return f"{proxy['type']}://{auth}@{server}:{port}/?{query}#{name}"

        if proxy['type'] == 'ss':
            credentials = f"{proxy['cipher']}:{proxy['password']}".encode()
            user_info = base64.urlsafe_b64encode(credentials).decode().rstrip('=')
            uri = f'ss://{user_info}@{server}:{port}'
            if proxy.get('plugin'):
                options = proxy.get('plugin-opts', {})
                plugin_parts = [proxy['plugin']]
                if options.get('mode'):
                    plugin_parts.append(f"mode={options['mode']}")
                if options.get('host'):
                    plugin_parts.append(f"host={options['host']}")
                if options.get('path'):
                    plugin_parts.append(f"path={options['path']}")
                if 'mux' in options:
                    mux = options['mux']
                    plugin_parts.append(f"mux={int(mux) if isinstance(mux, bool) else mux}")
                if options.get('tls'):
                    plugin_parts.append('tls')
                plugin = urllib.parse.quote(';'.join(plugin_parts), safe='')
                uri += f'/?plugin={plugin}'
            return f'{uri}#{name}'

        if proxy['type'] == 'vless':
            parameters = {
                'encryption': 'none',
                'type': proxy.get('network', 'tcp'),
            }
            if proxy.get('tls'):
                parameters['security'] = 'tls'
                parameters['sni'] = proxy.get('servername', proxy['server'])
            if proxy.get('client-fingerprint'):
                parameters['fp'] = proxy['client-fingerprint']
            websocket = proxy.get('ws-opts', {})
            if websocket.get('path'):
                parameters['path'] = websocket['path']
            websocket_host = websocket.get('headers', {}).get('Host')
            if websocket_host:
                parameters['host'] = websocket_host
            query = urllib.parse.urlencode(parameters, quote_via=urllib.parse.quote)
            return f"vless://{proxy['uuid']}@{server}:{port}?{query}#{name}"

        raise ValueError(f"unsupported proxy type: {proxy['type']}")

    def load_profile(self):
        request = urllib.parse.urlsplit(self.path)
        dual = os.environ.get('VPN_DUAL_STACK') == '1'
        # This optional policy contains no servers, subscription URLs or credentials.
        if dual and request.path == '/clash/qizhan-auto.conf':
            return AUTO_CONFIG.read_bytes(), 'text/plain; charset=utf-8'
        deployment = json.loads(DEPLOYMENT.read_text(encoding='utf-8'))
        shadowsocks = json.loads(SS_CONFIG.read_text(encoding='utf-8'))
        public_ipv4 = str(ipaddress.IPv4Address(os.environ.get('VPN_PUBLIC_IPV4', PUBLIC_IPV4)))
        public_ipv6 = str(ipaddress.IPv6Address(os.environ.get('VPN_PUBLIC_IPV6', PUBLIC_IP)))
        public_port = int(os.environ.get('VPN_IPV6_PORT', str(PUBLIC_PORT)))
        if not 1 <= public_port <= 65535:
            raise ValueError('VPN_IPV6_PORT must be between 1 and 65535')
        clash_path = '/clash/' + deployment['subscription_id']
        universal_path = '/sub/' + deployment['subscription_id']
        request_path = request.path
        include_ipv6 = urllib.parse.parse_qs(request.query).get('ipv6', ['1']) == ['1']
        if request_path not in (clash_path, universal_path):
            return None

        tunnel_websocket_ss = '🇸🇬 SG · CF-SG-Backbone-Shadowsocks-IPv4'
        tunnel_vless = '🇸🇬 SG · CF-SG-Backbone-VLESS-IPv4'
        cdn_websocket_ss = '🇸🇬 SG · CDN-Shadowsocks-WS-TLS-IPv4'
        cdn_vless = '🇸🇬 SG · CDN-VLESS-WS-TLS-IPv4'
        websocket_ss = '🇸🇬 SG · Direct-Shadowsocks-WS-TLS-IPv6'
        direct_ss = '🇸🇬 SG · Direct-Shadowsocks-IPv6'
        vless = '🇸🇬 SG · Direct-VLESS-WS-TLS-IPv6'
        proxies = [
            {
                'name': tunnel_websocket_ss,
                'type': 'ss',
                'server': 'tunnel.996cjz.com',
                'port': 443,
                'ip-version': 'ipv4',
                'cipher': shadowsocks['method'],
                'password': shadowsocks['password'],
                'udp': False,
                'plugin': 'v2ray-plugin',
                'plugin-opts': {
                    'mode': 'websocket',
                    'tls': True,
                    'host': 'tunnel.996cjz.com',
                    'path': deployment['ss_websocket_path'],
                    'mux': False,
                },
            },
            {
                'name': tunnel_vless,
                'type': 'vless',
                'server': 'tunnel.996cjz.com',
                'port': 443,
                'ip-version': 'ipv4',
                'uuid': deployment['client_uuid'],
                'network': 'ws',
                'tls': True,
                'servername': 'tunnel.996cjz.com',
                'client-fingerprint': 'chrome',
                'udp': True,
                'ws-opts': {
                    'path': deployment['websocket_path'],
                    'headers': {'Host': 'tunnel.996cjz.com'},
                },
            },
            {
                'name': cdn_websocket_ss,
                'type': 'ss',
                'server': 'sg.996cjz.com',
                'port': 443,
                'ip-version': 'ipv4',
                'cipher': shadowsocks['method'],
                'password': shadowsocks['password'],
                'udp': False,
                'plugin': 'v2ray-plugin',
                'plugin-opts': {
                    'mode': 'websocket',
                    'tls': True,
                    'host': 'sg.996cjz.com',
                    'path': deployment['ss_websocket_path'],
                    'mux': False,
                },
            },
            {
                'name': cdn_vless,
                'type': 'vless',
                'server': 'sg.996cjz.com',
                'port': 443,
                'ip-version': 'ipv4',
                'uuid': deployment['client_uuid'],
                'network': 'ws',
                'tls': True,
                'servername': 'sg.996cjz.com',
                'client-fingerprint': 'chrome',
                'udp': True,
                'ws-opts': {
                    'path': deployment['websocket_path'],
                    'headers': {'Host': 'sg.996cjz.com'},
                },
            },
            {
                'name': websocket_ss,
                'type': 'ss',
                'server': public_ipv6,
                'port': public_port,
                'cipher': shadowsocks['method'],
                'password': shadowsocks['password'],
                'udp': False,
                'plugin': 'v2ray-plugin',
                'plugin-opts': {
                    'mode': 'websocket',
                    'tls': True,
                    'host': 'sg.996cjz.com',
                    'path': deployment['ss_websocket_path'],
                    'mux': False,
                },
            },
            {
                'name': direct_ss,
                'type': 'ss',
                'server': public_ipv6,
                'port': public_port,
                'cipher': shadowsocks['method'],
                'password': shadowsocks['password'],
                'udp': False,
            },
            {
                'name': vless,
                'type': 'vless',
                'server': public_ipv6,
                'port': public_port,
                'uuid': deployment['client_uuid'],
                'network': 'ws',
                'tls': True,
                'servername': 'sg.996cjz.com',
                'client-fingerprint': 'chrome',
                'udp': True,
                'ws-opts': {
                    'path': deployment['websocket_path'],
                    'headers': {'Host': 'sg.996cjz.com'},
                },
            },
        ]
        # Reuse TLS SNI / WebSocket Host from the public certificate, while
        # connecting straight to the origin IPv4 to avoid the CDN detour.
        direct_vless = dict(proxies[3], name='🇸🇬 SG · Direct-VLESS-WS-TLS-IPv4', server=public_ipv4)
        direct_ws_ss = dict(proxies[2], name='🇸🇬 SG · Direct-Shadowsocks-WS-TLS-IPv4', server=public_ipv4)
        proxies = [direct_vless, direct_ws_ss] + proxies[:4] + (proxies[4:] if include_ipv6 else [])
        proxies += extra_proxies(deployment, public_ipv4)
        # Keep both subscription formats ordered by address family and route.
        direct_proxies = [p for p in proxies if p['server'] == public_ipv4]
        relay_proxies = [p for p in proxies if p['server'] not in (public_ipv4, public_ipv6)]
        ipv6_proxies = [p for p in proxies if p['server'] == public_ipv6]
        dual = dual and include_ipv6
        relay_v6 = []
        if dual:
            extra_v6, relay_v6 = additional_ipv6(direct_proxies, relay_proxies, public_ipv6)
            ipv6_proxies += extra_v6
        proxies = direct_proxies + relay_proxies + ipv6_proxies + relay_v6
        # Tiny health checks cannot detect poor sustained CDN throughput. Keep
        # legacy AUTO and FALLBACK on the origin IPv4 only.
        direct_names = [p['name'] for p in direct_proxies]
        relay_names = [p['name'] for p in relay_proxies]
        ipv6_names = [p['name'] for p in ipv6_proxies]
        if request_path == universal_path:
            lines = [self.proxy_uri(proxy) for proxy in proxies]
            body = base64.b64encode(('\n'.join(lines) + '\n').encode())
            return body, 'text/plain; charset=utf-8'

        config = {
            'ipv6': include_ipv6,
            'proxies': proxies,
            'proxy-groups': [
                {
                    'name': 'AUTO',
                    'type': 'url-test',
                    'proxies': direct_names,
                    'url': 'https://www.gstatic.com/generate_204',
                    'expected-status': 204,
                    'interval': 60,
                    'timeout': 8000,
                    'tolerance': 75,
                    'lazy': True,
                },
                {
                    'name': 'PROXY',
                    'type': 'select',
                    'proxies': ['AUTO', 'IPv4'] + (['IPv6'] if ipv6_names else []) + ['DIRECT'],
                },
                {
                    'name': 'IPv4',
                    'type': 'select',
                    'proxies': ['AUTO', 'FALLBACK', 'IPv4 · 直连', 'IPv4 · CDN / Backbone'],
                },
                {'name': 'IPv4 · 直连', 'type': 'select', 'proxies': direct_names},
                {'name': 'IPv4 · CDN / Backbone', 'type': 'select', 'proxies': relay_names},
                {
                    'name': 'FALLBACK',
                    'type': 'fallback',
                    'proxies': direct_names,
                    'url': 'https://www.gstatic.com/generate_204',
                    'expected-status': 204,
                    'interval': 60,
                    'timeout': 8000,
                    'lazy': True,
                },
            ] + ([{'name': 'IPv6', 'type': 'select', 'proxies': ipv6_names}] if ipv6_names else []),
            'rules': [
                'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
                'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
                'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
                'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
                'IP-CIDR6,::1/128,DIRECT,no-resolve',
                'IP-CIDR6,fc00::/7,DIRECT,no-resolve',
                'MATCH,PROXY',
            ],
        }
        if dual:
            groups = config['proxy-groups']
            manual = next(g for g in groups if g['name'] == 'PROXY')
            manual['proxies'].insert(1, '双栈容灾')
            if relay_v6:
                groups[-1]['proxies'] = ['IPv6 · 直连', 'IPv6 · CDN / Backbone']
                groups.extend([
                    {'name': 'IPv6 · 直连', 'type': 'select', 'proxies': ipv6_names},
                    {'name': 'IPv6 · CDN / Backbone', 'type': 'select',
                     'proxies': [p['name'] for p in relay_v6]},
                ])
            # Avoid the impaired relay v4 route. Never fall back to unproxied
            # internet traffic or a transport that cannot carry UDP.
            candidates = [p['name'] for p in direct_proxies + ipv6_proxies + relay_v6 if p['udp']]
            groups.append({
                'name': '双栈容灾', 'type': 'fallback', 'proxies': candidates,
                'url': 'https://www.gstatic.com/generate_204', 'expected-status': 204,
                'interval': 60, 'timeout': 4000, 'lazy': True,
            })
        # Emit flags as UTF-8: JSON surrogate-pair escapes are invalid in YAML.
        return json.dumps(config, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), 'application/yaml; charset=utf-8'

    def send_profile(self, include_body):
        request_path = urllib.parse.urlsplit(self.path).path
        challenge_prefix = '/.well-known/acme-challenge/'
        if request_path.startswith(challenge_prefix):
            token = request_path.removeprefix(challenge_prefix)
            challenge = ACME_ROOT / token
            if not token or '/' in token or not challenge.is_file():
                self.send_error(404)
                return
            body = challenge.read_bytes()
            content_type = 'text/plain; charset=utf-8'
        else:
            try:
                profile = self.load_profile()
            except Exception:
                self.send_error(500)
                return
            if profile is None:
                self.send_error(404)
                return
            body, content_type = profile
        self.send_response(200)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        if request_path == '/clash/qizhan-auto.conf':
            self.send_header('Content-Disposition', 'attachment; filename="qizhan-auto.conf"')
        else:
            self.send_header('Profile-Update-Interval', '12')
        self.end_headers()
        if include_body:
            self.wfile.write(body)

    def do_GET(self):
        self.send_profile(True)

    def do_HEAD(self):
        self.send_profile(False)

    def log_message(self, format, *args):
        return


if __name__ == '__main__':
    if os.environ.get('VPN_DUAL_STACK') == '1':
        threading.Thread(target=refresh_relays, daemon=True).start()
    http.server.ThreadingHTTPServer(('127.0.0.1', 2097), Handler).serve_forever()
