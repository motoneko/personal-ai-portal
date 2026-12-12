import base64
import json
import unittest
from urllib.parse import parse_qs, unquote, urlsplit

import extra_protocols
import subscription_server as subscription
import test_subscription as fixtures


EXTRA = {
    'vmess': {'uuid': 'f47ac10b-58cc-4372-a567-0e02b2c3d479', 'path': '/vmess-fixture'},
    'anytls': {'password': 'fixture@: /中文?#%', 'port': 8443},
    'hysteria2': {'password': 'fixture-hy2@:?#%', 'port': 8443},
}


class ExtraProtocolsTest(unittest.TestCase):
    profile = fixtures.SubscriptionTest.profile

    def setUp(self):
        fixtures.SubscriptionTest.setUp(self)
        self.before = json.loads(self.profile('clash')[0])
        self.deployment = json.loads(subscription.DEPLOYMENT.read_text())
        self.deployment['extra_protocols'] = json.loads(json.dumps(EXTRA))
        self.save()

    def save(self):
        subscription.DEPLOYMENT.write_text(json.dumps(self.deployment))

    def test_existing_nodes_preserved_and_only_direct_nodes_in_auto(self):
        config = json.loads(self.profile('clash')[0])
        by_name = {p['name']: p for p in config['proxies']}
        for proxy in self.before['proxies']:
            self.assertEqual(by_name[proxy['name']], proxy)
        self.assertEqual(len(config['proxies']), 14)
        self.assertEqual(len(json.loads(self.profile('clash', '?ipv6=0')[0])['proxies']), 11)
        direct = [p['name'] for p in config['proxies'] if p['server'] == subscription.PUBLIC_IPV4]
        self.assertEqual(len(direct), 5)
        groups = {g['name']: g for g in config['proxy-groups']}
        for group in [groups[n] for n in ['AUTO', 'FALLBACK', 'IPv4 · 直连']]:
            self.assertEqual(group['proxies'], direct)
            self.assertFalse(any('CDN' in name or 'Backbone' in name for name in group['proxies']))
        self.assertEqual(groups['PROXY']['proxies'], ['AUTO', 'IPv4', 'IPv6', 'DIRECT'])
        self.assertEqual(len(groups['IPv4 · CDN / Backbone']['proxies']), 6)
        self.assertEqual(len(groups['IPv6']['proxies']), 3)
        self.assertEqual([p['name'] for p in config['proxies'][:5]], direct)
        for proxy in [p for p in config['proxies'] if p['type'] in ('anytls', 'hysteria2')]:
            self.assertEqual(proxy['server'], subscription.PUBLIC_IPV4)
            self.assertEqual(proxy['sni'], 'sg.996cjz.com')
            self.assertFalse(proxy['skip-cert-verify'])

    def test_universal_uri_roundtrip_preserves_auth_tls_and_websocket(self):
        proxies = json.loads(self.profile('clash')[0])['proxies']
        uris = base64.b64decode(self.profile('sub')[0]).decode().splitlines()
        self.assertEqual(len(uris), 14)
        for p, uri in zip(proxies, uris):
            if p['type'] not in ('vmess', 'anytls', 'hysteria2'):
                continue
            if p['type'] == 'vmess':
                d = json.loads(base64.b64decode(uri.removeprefix('vmess://')))
                self.assertEqual((d['ps'], d['add'], int(d['port'])), (p['name'], p['server'], p['port']))
                self.assertEqual((d['id'], d['aid'], d['scy']), (p['uuid'], '0', 'auto'))
                self.assertEqual((d['net'], d['tls'], d['sni']), ('ws', 'tls', p['servername']))
                self.assertEqual((d['path'], d['host']), (p['ws-opts']['path'], p['ws-opts']['headers']['Host']))
            else:
                d = urlsplit(uri)
                self.assertEqual((d.scheme, d.hostname, d.port), (p['type'], p['server'], p['port']))
                self.assertEqual(unquote(d.username), p['password'])
                self.assertEqual(unquote(d.fragment), p['name'])
                self.assertEqual(parse_qs(d.query), {'sni': ['sg.996cjz.com'], 'insecure': ['0']})

    def test_disabled_protocols_are_not_advertised(self):
        for settings in self.deployment['extra_protocols'].values():
            settings['enabled'] = False
        self.save()
        self.assertEqual(json.loads(self.profile('clash')[0]), self.before)

    def test_bad_metadata_rejected(self):
        for protocol, field, value in [('vmess', 'uuid', 'bad'), ('vmess', 'path', '/ws\nbackend bad'),
                                        ('anytls', 'port', True), ('anytls', 'port', 0),
                                        ('hysteria2', 'port', 65536), ('hysteria2', 'password', '')]:
            with self.subTest(protocol=protocol, field=field):
                self.deployment['extra_protocols'] = json.loads(json.dumps(EXTRA))
                self.deployment['extra_protocols'][protocol][field] = value
                self.save()
                with self.assertRaises(ValueError):
                    self.profile('clash')

    def test_runtime_requires_auth_and_blocks_private_destinations(self):
        config = extra_protocols.server_config(self.deployment, '/run/credentials/service/tls.pem')
        vmess, anytls, hy2 = config['inbounds']
        self.assertEqual((vmess['listen'], vmess['listen_port']), ('127.0.0.1', 10081))
        self.assertEqual(vmess['users'][0]['uuid'], EXTRA['vmess']['uuid'])
        self.assertEqual(vmess['transport']['path'], EXTRA['vmess']['path'])
        for p in [anytls, hy2]:
            self.assertEqual(p['users'][0]['password'], EXTRA[p['type']]['password'])
            self.assertTrue(p['tls']['enabled'])
        self.assertEqual(config['route']['rules'], [{'action': 'resolve'}, {'ip_is_private': True, 'action': 'reject'}])
        self.assertNotIn('up_mbps', hy2)
        self.assertNotIn('down_mbps', hy2)

    def test_haproxy_adds_only_three_routes_and_preserves_old_backends(self):
        original = 'global\n    maxconn 1024\n'
        for name in ['private_https', 'private_http', 'cloudflared_vpn']:
            original += f'frontend {name}\n    mode http\n    acl websocket hdr(Upgrade) -i websocket\n    use_backend existing if websocket\n    default_backend website\n\n'
        original += 'backend existing\n    mode http\n    server old 127.0.0.1:10000\n'
        result = extra_protocols.haproxy_config(original, self.deployment)
        self.assertEqual(result.count('acl qizhan_vmess_path'), 3)
        self.assertEqual(result.count('use_backend existing if websocket'), 3)
        self.assertIn('use_backend qizhan_vmess if tunnel_host qizhan_vmess_path websocket', result)
        self.assertIn('server old 127.0.0.1:10000', result)
        with self.assertRaises(ValueError):
            extra_protocols.haproxy_config(result, self.deployment)
        with self.assertRaises(ValueError):
            extra_protocols.haproxy_config(original.replace('frontend private_http', 'frontend unknown'), self.deployment)


if __name__ == '__main__':
    unittest.main()
