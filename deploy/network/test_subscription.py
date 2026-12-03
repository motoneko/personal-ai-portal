import base64
import json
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

    def profile(self, prefix):
        self.handler.path = '/' + prefix + '/test-subscription'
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
        self.assertEqual(len(found), 3)

    def test_explicit_numeric_mux_zero_is_not_dropped(self):
        body, _ = self.profile('clash')
        proxy = next(p for p in json.loads(body)['proxies'] if p.get('plugin'))
        for value, expected in [(False, '0'), (0, '0'), (8, '8')]:
            proxy['plugin-opts']['mux'] = value
            uri = subscription.Handler.proxy_uri(proxy)
            self.assertIn('mux=' + expected, parse_qs(urlsplit(uri).query)['plugin'][0].split(';'))

    def test_plain_ss_and_vless_exports_are_preserved(self):
        universal, _ = self.profile('sub')
        uris = base64.b64decode(universal).decode().splitlines()
        self.assertEqual(len(uris), 7)
        self.assertEqual(sum(u.startswith('vless://') for u in uris), 3)
        plain = next(u for u in uris if unquote(urlsplit(u).fragment) == '🇸🇬 SG · Existing-Shadowsocks')
        self.assertEqual(parse_qs(urlsplit(plain).query), {})
        self.assertEqual(urlsplit(plain).hostname, subscription.PUBLIC_IP)

    def test_country_labels_and_group_references(self):
        body, _ = self.profile('clash')
        profile = json.loads(body)
        names = {p['name'] for p in profile['proxies']}
        self.assertEqual(len(names), 7)
        self.assertTrue(all(n.startswith('🇸🇬 SG · ') for n in names))
        for group in profile['proxy-groups']:
            self.assertTrue(set(group['proxies']) <= names | {'DIRECT'})
        universal, _ = self.profile('sub')
        self.assertEqual({unquote(urlsplit(u).fragment) for u in base64.b64decode(universal).decode().splitlines()}, names)

    def test_wrong_subscription_identifier_does_not_return_profile(self):
        self.handler.path = '/sub/not-the-token'
        self.assertIsNone(self.handler.load_profile())


if __name__ == '__main__':
    unittest.main()
