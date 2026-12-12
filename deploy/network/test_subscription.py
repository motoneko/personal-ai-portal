import base64
import json
import os
from pathlib import Path
import tempfile
import unittest
from urllib.parse import parse_qs, unquote, urlsplit
from unittest.mock import patch
import subscription_server as subscription


class SubscriptionTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        deployment = Path(self.temp.name) / 'deployment.json'
        ss = Path(self.temp.name) / 'ss.json'
        deployment.write_text(json.dumps({'subscription_id': 'test-subscription',
            'ss_websocket_path': '/ws-fixture', 'websocket_path': '/vless-fixture',
            'client_uuid': 'test-uuid'}))
        ss.write_text(json.dumps({'method': 'chacha20-ietf-poly1305', 'password': 'test-password'}))
        for name, value in [('DEPLOYMENT', deployment), ('SS_CONFIG', ss)]:
            patcher = patch.object(subscription, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.handler = object.__new__(subscription.Handler)

    def profile(self, prefix, query=""):
        self.handler.path = '/' + prefix + '/test-subscription' + query
        return self.handler.load_profile()

    def test_export_roundtrip_retains_disabled_mux_for_all_websocket_ss_nodes(self):
        clash, _ = self.profile('clash')
        expected = {p['name']: p for p in json.loads(clash)['proxies'] if p.get('plugin')}
        universal, _ = self.profile('sub')
        found = set()
        for uri in base64.b64decode(universal).decode().splitlines():
            parsed = urlsplit(uri)
            params = parse_qs(parsed.query)
            if 'plugin' not in params:
                continue
            name = unquote(parsed.fragment)
            original = expected[name]
            plugin = params['plugin'][0].split(';')
            self.assertEqual(plugin[0], original['plugin'])
            self.assertIn('mux=0', plugin)
            self.assertIn('tls', plugin)
            for key in ['mode', 'host', 'path']:
                self.assertIn(key + '=' + original['plugin-opts'][key], plugin)
            self.assertEqual(parsed.hostname, original['server'])
            self.assertEqual(parsed.port, original['port'])
            self.assertEqual(base64.b64decode(parsed.username).decode(),
                             original['cipher'] + ':' + original['password'])
            found.add(name)
        self.assertEqual(found, set(expected))
        self.assertEqual(len(found), 4)

    def test_explicit_numeric_mux_zero_is_not_dropped(self):
        body, _ = self.profile('clash')
        proxy = next(p for p in json.loads(body)['proxies'] if p.get('plugin'))
        for value, expected in [(False, '0'), (0, '0'), (8, '8')]:
            proxy['plugin-opts']['mux'] = value
            uri = subscription.Handler.proxy_uri(proxy)
            self.assertIn('mux=' + expected, parse_qs(urlsplit(uri).query)['plugin'][0].split(';'))

    def test_plain_ss_and_vless_exports_are_preserved(self):
        universal, _ = self.profile('sub', '?ipv6=1')
        uris = base64.b64decode(universal).decode().splitlines()
        self.assertEqual(len(uris), 9)
        self.assertEqual(sum(u.startswith('vless://') for u in uris), 4)
        plain = next(u for u in uris if unquote(urlsplit(u).fragment) == '🇸🇬 SG · Direct-Shadowsocks-IPv6')
        self.assertEqual(parse_qs(urlsplit(plain).query), {})
        self.assertEqual(urlsplit(plain).hostname, subscription.PUBLIC_IP)

    def test_country_labels_and_group_references(self):
        body, _ = self.profile('clash')
        profile = json.loads(body)
        names = {p['name'] for p in profile['proxies']}
        self.assertEqual(len(names), 9)
        self.assertTrue(all(n.startswith('🇸🇬 SG · ') for n in names))
        groups = {g['name']: g for g in profile['proxy-groups']}
        for group in profile['proxy-groups']:
            self.assertTrue(group['proxies'])
            self.assertTrue(set(group['proxies']) <= names | set(groups) | {'DIRECT'})
        def leaves(name, ancestors=()):
            self.assertNotIn(name, ancestors, 'group reference cycle')
            if name not in groups:
                return {name}
            return set().union(*(leaves(n, ancestors + (name,)) for n in groups[name]['proxies']))
        self.assertEqual(leaves('PROXY'), names | {'DIRECT'})
        universal, _ = self.profile('sub')
        self.assertEqual({unquote(urlsplit(u).fragment) for u in base64.b64decode(universal).decode().splitlines()}, names)

    def test_dual_stack_default_and_explicit_ipv6_opt_out(self):
        default = json.loads(self.profile('clash')[0])
        v4 = json.loads(self.profile('clash', '?ipv6=0')[0])
        self.assertEqual(json.loads(self.profile('clash', '?ipv6=1')[0]), default)
        self.assertTrue(default['ipv6'])
        self.assertFalse(v4['ipv6'])
        self.assertEqual(len(default['proxies']), 9)
        self.assertEqual(len(v4['proxies']), 6)
        self.assertTrue(all(':' not in p['server'] for p in v4['proxies']))
        self.assertEqual(sum(':' in p['server'] for p in default['proxies']), 3)
        self.assertEqual(len(base64.b64decode(self.profile('sub')[0]).decode().splitlines()), 9)
        for query in ['?ipv6=0', '?ipv6=true', '?ipv6=1&ipv6=0']:
            self.assertEqual(json.loads(self.profile('clash', query)[0]), v4)
        self.assertNotIn('IPv6', {g['name'] for g in v4['proxy-groups']})
        self.assertEqual({g['name']: g for g in v4['proxy-groups']}['PROXY']['proxies'], ['AUTO', 'IPv4', 'DIRECT'])
        self.assertEqual(default['proxy-groups'][0]['name'], 'AUTO')
        self.assertEqual(v4['proxy-groups'][0]['name'], 'AUTO')

    def test_direct_tls_identity_and_auto_group(self):
        config = json.loads(self.profile('clash')[0])
        direct = config['proxies'][:2]
        self.assertTrue(all(p['server'] == subscription.PUBLIC_IPV4 and p['port'] == 443 for p in direct))
        self.assertEqual(direct[0]['servername'], 'sg.996cjz.com')
        self.assertEqual(direct[0]['ws-opts']['headers']['Host'], 'sg.996cjz.com')
        self.assertEqual(direct[1]['plugin-opts']['host'], 'sg.996cjz.com')
        self.assertTrue(direct[1]['plugin-opts']['tls'])
        self.assertFalse(direct[1]['plugin-opts']['mux'])
        groups = {g['name']: g for g in config['proxy-groups']}
        manual, auto, fallback = (groups[n] for n in ['PROXY', 'AUTO', 'FALLBACK'])
        self.assertEqual(groups['IPv4']['proxies'][0], 'AUTO')
        self.assertEqual(auto['type'], 'url-test')
        self.assertEqual(auto['proxies'], [p['name'] for p in direct])
        self.assertEqual(manual['proxies'], ['AUTO', 'IPv4', 'IPv6', 'DIRECT'])
        self.assertNotIn('DIRECT', auto['proxies'])
        self.assertEqual(auto['timeout'], 8000)
        self.assertEqual(auto['expected-status'], 204)
        self.assertEqual(fallback['type'], 'fallback')
        self.assertEqual(fallback['proxies'], auto['proxies'])
        for group in [auto, fallback]:
            self.assertEqual(group['interval'], 60)
            self.assertEqual(group['timeout'], 8000)
            self.assertEqual(group['expected-status'], 204)

    def test_address_family_and_route_groups_are_isolated(self):
        default = json.loads(self.profile('clash')[0])
        v4 = json.loads(self.profile('clash', '?ipv6=0')[0])
        groups = {g['name']: g for g in default['proxy-groups']}
        v4groups = {g['name']: g for g in v4['proxy-groups']}
        for name in ['IPv4', 'AUTO', 'FALLBACK', 'IPv4 · 直连', 'IPv4 · CDN / Backbone']:
            self.assertEqual(groups[name], v4groups[name])
        ipv6_names = {p['name'] for p in default['proxies'] if ':' in p['server']}
        self.assertEqual(len(ipv6_names), 3)
        self.assertEqual(set(groups['IPv6']['proxies']), ipv6_names)
        self.assertTrue(all(n.endswith('-IPv6') for n in ipv6_names))
        self.assertEqual([p['name'] for p in default['proxies'][-3:]], groups['IPv6']['proxies'])
        self.assertEqual(len(groups['IPv4 · CDN / Backbone']['proxies']), 4)
        for name in ['AUTO', 'FALLBACK', 'IPv4 · 直连', 'IPv4 · CDN / Backbone']:
            self.assertTrue(ipv6_names.isdisjoint(groups[name]['proxies']))

    def test_migrated_addresses_preserve_credentials_and_domain_tls(self):
        before = json.loads(self.profile('clash', '?ipv6=1')[0])
        with patch.dict(os.environ, {'VPN_PUBLIC_IPV4': '192.0.2.20',
                                    'VPN_PUBLIC_IPV6': '2001:db8::20',
                                    'VPN_IPV6_PORT': '443'}):
            after = json.loads(self.profile('clash', '?ipv6=1')[0])
            uris = base64.b64decode(self.profile('sub', '?ipv6=1')[0]).decode().splitlines()
        self.assertTrue(all(p['server'] == '192.0.2.20' for p in after['proxies'][:2]))
        self.assertEqual(after['proxies'][2:6], before['proxies'][2:6])
        self.assertEqual(after['proxy-groups'], before['proxy-groups'])
        for old, new in zip(before['proxies'], after['proxies']):
            self.assertEqual(new.get('password'), old.get('password'))
            self.assertEqual(new.get('uuid'), old.get('uuid'))
        for p in after['proxies'][6:]:
            self.assertEqual((p['server'], p['port']), ('2001:db8::20', 443))
            if p.get('tls'):
                self.assertEqual(p['servername'], 'sg.996cjz.com')
            if p.get('plugin'):
                self.assertEqual(p['plugin-opts']['host'], 'sg.996cjz.com')
                self.assertFalse(p['plugin-opts']['mux'])
        for uri in uris:
            p = urlsplit(uri)
            self.assertNotIn(p.hostname, [subscription.PUBLIC_IP, subscription.PUBLIC_IPV4])
            if p.hostname == '2001:db8::20' and p.scheme == 'vless':
                self.assertEqual(parse_qs(p.query)['sni'], ['sg.996cjz.com'])

    def test_invalid_migration_addresses_are_rejected(self):
        for env in [{'VPN_PUBLIC_IPV4': 'not-an-ip'},
                    {'VPN_PUBLIC_IPV6': '192.0.2.20'},
                    {'VPN_IPV6_PORT': '0'}, {'VPN_IPV6_PORT': '65536'}]:
            with self.subTest(env=env), patch.dict(os.environ, env):
                with self.assertRaises(ValueError):
                    self.profile('clash')

    def test_wrong_subscription_identifier_does_not_return_profile(self):
        self.handler.path = '/sub/not-the-token'
        self.assertIsNone(self.handler.load_profile())


if __name__ == '__main__':
    unittest.main()
