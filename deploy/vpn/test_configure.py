import copy
import unittest

from configure import render_core, render_routes


class TestVPNStaging(unittest.TestCase):
    def test_listener_scope(self):
        source = {"inbounds": [{"tag": tag} for tag in ("vmess-ws", "anytls", "hysteria2")],
                  "route": {"rules": [{"ip_is_private": True, "action": "reject"}]}}
        original = copy.deepcopy(source)
        config = render_core(source, {"client_uuid": "fixture", "extra_protocols": {
            "vmess": {"uuid": "fixture"}}}, {"method": "fixture", "password": "fixture"}, "x"*40)
        self.assertEqual(original, source)
        self.assertEqual(config["inbounds"][:3], original["inbounds"])
        self.assertTrue(all(r["listen"] == "127.0.0.1" for r in config["inbounds"][3:]))
        self.assertEqual(config["experimental"]["clash_api"]["external_controller"], "127.0.0.1:16109")
        rule = config["route"]["rules"][0]
        self.assertEqual((rule["network"], rule["ip_cidr"], rule["port_range"]),
                         ("udp", ["192.0.2.1/32"], ["16110:16125"]))
        self.assertEqual(config["route"]["rules"][-1]["action"], "reject")

    def test_existing_paths_and_fallbacks(self):
        routes = """frontend cloudflared_vpn
    use_backend xray_vless if tunnel_host vless_path websocket
backend xray_vless
    server xray 127.0.0.1:10000 check
backend ss_websocket
    server plugin 127.0.0.1:10080 check
backend qizhan_vmess
    server vmess 127.0.0.1:10081 check
backend shadowsocks_tcp
    server shadowsocks 127.0.0.1:8388 check
"""
        after = render_routes(routes)
        self.assertEqual(after.count(" backup\n"), 4)
        self.assertEqual(after.count("X-Qz-IP %[src]"), 3)
        self.assertEqual(after.count("if vpn_edge || vpn_tunnel"), 3)
        self.assertEqual(after.split("backend xray_vless\n")[0], routes.split("backend xray_vless\n")[0])
        with self.assertRaises(ValueError):
            render_routes(after)
        with self.assertRaises(ValueError):
            render_routes(routes.replace("10080", "9090"))
