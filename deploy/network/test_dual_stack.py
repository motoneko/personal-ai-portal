import base64
import json
import os
import re
import socket
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import subscription_server as sub
import test_extra_protocols as extra

HOSTS = sub.RELAY_HOSTS
A, B = '2606:4700::123', '2606:4700::456'


class DualStackTest(unittest.TestCase):
    profile = extra.ExtraProtocolsTest.profile
    save = extra.ExtraProtocolsTest.save

    def setUp(self):
        extra.ExtraProtocolsTest.setUp(self)
        self.legacy = json.loads(self.profile('clash')[0])
        self.v4 = self.profile('sub', '?ipv6=0')
        now = time.monotonic()
        for scope in (patch.dict(os.environ, {'VPN_DUAL_STACK': '1'}),
                      patch.object(sub, 'relay_snapshot', {HOSTS[0]: (A, now), HOSTS[1]: (B, now)}),
                      patch.object(sub, 'AUTO_CONFIG', Path(__file__).with_name('qizhan-auto.conf'))):
            scope.start()
            self.addCleanup(scope.stop)

    def test_resolver_deduplicates_rotates_and_expires(self):
        records = [(socket.AF_INET6, 1, 6, '', (v, 443, 0, 0)) for v in [B, B, '::1', '2001:db8::a', A]]
        with patch.object(socket, 'getaddrinfo', return_value=records):
            current = sub.resolve_relays({}, 100)
        self.assertEqual(current, {HOSTS[0]: (A, 100), HOSTS[1]: (B, 100)})
        with patch.object(socket, 'getaddrinfo', side_effect=socket.gaierror):
            self.assertEqual(sub.resolve_relays(current, 200), current)
            self.assertEqual(sub.resolve_relays(current, 3700), {})
        with patch.object(socket, 'getaddrinfo', return_value=records[:1]):
            self.assertEqual(sub.resolve_relays(current, 200), {h: (B, 200) for h in HOSTS})

    def test_groups_and_universal_addresses(self):
        self.assertEqual(self.profile('sub', '?ipv6=0'), self.v4)
        cfg = json.loads(self.profile('clash')[0])
        nodes = cfg['proxies']
        self.assertEqual(nodes[:14], self.legacy['proxies'])
        self.assertEqual(len(nodes), 23)
        names = {p['name'] for p in nodes}
        self.assertEqual(len(names), 23)
        groups = {g['name']: g for g in cfg['proxy-groups']}
        self.assertEqual(groups['AUTO'], self.legacy['proxy-groups'][0])
        self.assertEqual(len(groups['IPv6 · 直连']['proxies']), 6)
        self.assertEqual(len(groups['IPv6 · CDN / Backbone']['proxies']), 6)
        for group in cfg['proxy-groups']:
            self.assertTrue(group['proxies'])
            self.assertTrue(set(group['proxies']) <= names | set(groups) | {'DIRECT'})
        self.assertIn('双栈容灾', groups['PROXY']['proxies'])
        self.assertEqual(groups['双栈容灾']['type'], 'fallback')
        self.assertEqual(groups['双栈容灾']['proxies'],
                         [n['name'] for n in nodes if n['udp'] and n['server'] not in HOSTS])
        self.assertEqual(len(groups['双栈容灾']['proxies']), 12)
        uris = base64.b64decode(self.profile('sub')[0]).decode().splitlines()
        self.assertEqual(len(uris), 23)
        for n, uri in zip(nodes[14:], uris[14:]):
            original = next(p for p in nodes[:14] if p['name'] == n['name'].replace('IPv6', 'IPv4'))
            self.assertEqual(n, dict(original, name=n['name'], server=n['server'], **{'ip-version': 'ipv6'}))
            self.assertEqual(n['server'], {HOSTS[0]: A, HOSTS[1]: B}.get(original['server'], sub.PUBLIC_IP))
            if n['type'] == 'vmess':
                row = json.loads(base64.b64decode(uri.split('://')[1]))
                self.assertEqual((row['add'], row['sni'], row['host'], row['tls']),
                                 (n['server'], n['servername'], n['servername'], 'tls'))
            else:
                parsed = urlsplit(uri)
                self.assertEqual((parsed.hostname, parsed.port), (n['server'], n['port']))
                opts = parse_qs(parsed.query)
                if n['type'] == 'ss':
                    self.assertIn('host=' + original['server'], opts['plugin'][0])
                    self.assertIn(';tls', opts['plugin'][0])
                elif n['type'] == 'vless':
                    self.assertEqual(opts['host'], opts['sni'])
                    self.assertEqual(opts['sni'], [n['servername']])
                else:
                    self.assertEqual(opts['sni'], [n['sni']])
                    self.assertEqual(opts['insecure'], ['0'])

    def test_dns_unavailable_preserves_direct_and_legacy(self):
        with patch.object(sub, 'relay_snapshot', {HOSTS[0]: (A, time.monotonic()-3601)}), \
             patch.object(socket, 'getaddrinfo', side_effect=AssertionError('no DNS in request')):
            cfg = json.loads(self.profile('clash')[0])
        self.assertEqual(len(cfg['proxies']), 17)
        self.assertEqual(cfg['proxies'][:14], self.legacy['proxies'])
        self.assertNotIn('IPv6 · CDN / Backbone', [g['name'] for g in cfg['proxy-groups']])

    def test_policy_is_public_but_never_an_export(self):
        cfg = json.loads(self.profile('clash')[0])
        self.handler.path = '/clash/qizhan-auto.conf'
        with patch.object(sub, 'DEPLOYMENT', None), patch.object(sub, 'SS_CONFIG', None):
            policy = self.handler.load_profile()[0].decode()
        self.assertNotIn('[Proxy]', policy)
        self.assertNotIn('test-subscription', policy)
        self.assertIn('FINAL,QZ-AUTO', policy)
        pattern = re.search('policy-regex-filter=([^,]+)', policy)[1]
        self.assertFalse(re.search(pattern, 'Other subscription Direct-VLESS-WS-TLS-IPv4'))
        auto = next(g for g in cfg['proxy-groups'] if g['name'] == '双栈容灾')
        self.assertEqual([p['name'] for p in cfg['proxies'] if re.search(pattern, p['name'])], auto['proxies'])
        self.handler.path = '/clash/qizhan-auto.conf/extra'
        self.assertIsNone(self.handler.load_profile())
