import unittest
from configure_tunnel import transform

FIXTURE = '''global
    maxconn 64
defaults
    mode http
    timeout connect 2s
    timeout client 5s
    timeout server 5s
frontend public_mux
    bind 127.0.0.1:18080
    mode tcp
    default_backend local_clear_http
backend local_clear_http
    mode tcp
    server http 127.0.0.1:9080 check send-proxy-v2
frontend private_http
    bind 127.0.0.1:9080 accept-proxy
    mode http
    acl ss_ws_path path /ss-fixture
    acl vless_path path /vless-fixture
    acl websocket hdr(Upgrade) -i websocket
    http-response set-header X-Test-Client %[src]
    use_backend ss_websocket if ss_ws_path websocket
    use_backend xray_vless if vless_path websocket
    default_backend reject_http
backend ss_websocket
    server ss 127.0.0.1:18082
backend xray_vless
    server xray 127.0.0.1:18083
backend reject_http
    http-request deny deny_status 404
'''


class TunnelTest(unittest.TestCase):
    def test_dedicated_plain_http_and_preserved_proxy_ingress(self):
        result = transform(FIXTURE)
        self.assertIn('bind 127.0.0.1:9081 accept-proxy', result)
        self.assertIn('server http 127.0.0.1:9081 check send-proxy-v2', result)
        tunnel = result.split('frontend cloudflared_vpn\n')[1]
        self.assertIn('bind 127.0.0.1:9080\n', tunnel)
        self.assertNotIn('accept-proxy', tunnel)
        self.assertIn('if tunnel_host ss_ws_path websocket', tunnel)
        self.assertIn('if tunnel_host vless_path websocket', tunnel)
        self.assertNotIn('personal_ai_portal', tunnel)
        self.assertEqual(transform(result), result)

    def test_unexpected_topology_is_rejected(self):
        for source in [FIXTURE.replace(' accept-proxy', ''),
                       FIXTURE.replace(' send-proxy-v2', ''),
                       FIXTURE.replace('acl ss_ws_path', 'acl missing_path'),
                       FIXTURE+'\nfrontend occupied\n    bind 127.0.0.1:9081\n']:
            with self.assertRaises(ValueError): transform(source)
