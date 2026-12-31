import json
import os
from pathlib import Path
import socket
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from link_health import HANDSHAKES, History, RANGES, client_rows, delta
import link_probe


class LinkTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.db = sqlite3.connect(self.root / "db")
        self.addCleanup(self.db.close)
        self.store = History(self.db)
        self.now = 1800000030

    def test_counter_reset_gap_and_cpu(self):
        a = dict(ticks=100, idle=12, pps=31, retrans=9, memory=46)
        b = dict(ticks=200, idle=82, pps=33, retrans=0, memory=59)
        self.assertEqual(delta(a, b), dict(cpu=30, pps=2, memory=59))
        self.assertEqual(delta(None, b), {"memory": 59})
        self.assertNotIn("pps", delta(b, a))

    def test_private_inbox_whitelist_and_replay(self):
        now = self.now
        row = dict(at=now, **dict.fromkeys(HANDSHAKES, 55))
        file = self.root / "in"
        file.write_text(
            json.dumps(
                [
                    None,
                    {**row, "at": now - 86401},
                    {**row, "at": now + 60},
                    {**row, "tag": "private"},
                    {**row, "ss": True},
                    {**row, "tls443": -3},
                    {**row, "vless": 90000},
                    {**row, "quic8443": "secret"},
                    row,
                    row,
                ]
            )
        )
        self.assertEqual(
            list(client_rows(file, 0, now)), [(now, dict.fromkeys(HANDSHAKES, 55))]
        )
        self.assertFalse(list(client_rows(file, now, now)))
        file.write_text("[")
        self.assertFalse(list(client_rows(file, 0, now)))

    def test_rollup_extrema_late_samples_and_restarts(self):
        ts = self.now
        with self.db:
            self.store.add(
                ts - 20, "metrics", dict(pps=15, memory=55, available=700, cpu=49), ts
            )
            self.store.add(
                ts - 10, "metrics", dict(pps=2, memory=88, available=800, cpu=16), ts
            )
            self.store.add(ts - 1, "host", {"tls443": 6}, ts)
            self.store.add(ts - 8, "client", {"quic8443": -1}, ts)
        r = History(self.db)
        self.assertEqual(r.last("client"), ts - 8)
        r.add(ts - 8, "client", {"quic8443": 100}, ts)
        r.add(ts, "client", {"quic8443": 30}, ts)
        r.publish(self.root, ts, {"pps": 1})
        for span in RANGES:
            path = self.root / (span + ".json")
            self.assertEqual(path.stat().st_mode & 0o777, 0o640)
            result = json.loads(path.read_text())
            self.assertEqual(len(result["bins"]), 1)
            x = result["bins"][0]
            self.assertEqual(
                x["metrics"], dict(samples=2, pps=17, memory=88, available=700, cpu=49)
            )
            self.assertEqual(
                x["checks"], {"client_quic8443": [1, 2, 30], "host_tls443": [1, 1, 6]}
            )
        r.add(ts - 10, "client", {"quic8443": 7}, ts)
        r.publish(self.root, ts + 31 * 86400, {})
        self.assertEqual(
            self.db.execute("select count(*) from history").fetchone()[0], 0
        )

    def test_short_latency_spike_survives_long_rollups(self):
        ts = self.now
        for i, ms in enumerate([4121, 250, 252, -1]):
            self.store.add(ts + i, "client", {"hysteria2": ms}, ts + i)
        self.store.publish(self.root, ts + 3, {})
        for span in RANGES:
            b = json.loads((self.root / (span + ".json")).read_bytes())["bins"][0]
            self.assertEqual(b["checks"]["client_hysteria2"], [3, 4, 4623])
            self.assertEqual(b["peaks"], {"client_hysteria2": 4121})

    def test_fixed_destinations(self):
        ip, host = "192.0.2.7", "example.org"
        n = {
            "type": "anytls",
            "sni": host,
            "port": 8443,
            "server": ip,
            "password": "fixture",
        }
        self.assertTrue(link_probe.outbound(n, ip, host)["tls"]["enabled"])
        for field, value in [
            ("port", 444),
            ("server", "127.0.0.1"),
            ("sni", "other.example"),
        ]:
            self.assertIsNone(link_probe.outbound({**n, field: value}, ip, host))
        with self.assertRaises(ValueError):
            link_probe.check("invalid", host)

    def test_reserve_distinct_loopback_ports_until_handoff(self):
        profile = self.root / "fixture"
        names = link_probe.NODES
        profile.write_text(json.dumps({"proxies": [{"tag": n} for n in names]}))
        config = self.root / "config"
        saved = {}

        def write(data):
            listeners = json.loads(data)["inbounds"]
            for entry in listeners:
                self.assertEqual(entry["listen"], "127.0.0.1")
                addr = entry["listen"], entry["listen_port"]
                with socket.socket() as other, self.assertRaises(OSError):
                    other.bind(addr)
                saved[entry["tag"].removesuffix("-in")] = addr[1]

        with (
            patch.object(link_probe, "outbound", side_effect=lambda p, *_: p),
            patch.object(Path, "write_text", side_effect=write),
        ):
            ports = link_probe.prepare_nodes(
                profile, "192.0.2.1", "example.org", "fixture", config
            )
        self.assertEqual(len(set(ports.values())), len(names))
        self.assertEqual(ports, saved)
        for port in ports.values():
            with socket.socket() as other:
                other.bind(("127.0.0.1", port))

    def test_workstation_route_is_explicit_and_avoids_tun(self):
        routes = [
            dict(dev="eth1", gateway="198.18.0.2"),
            dict(dev="eth2", gateway="192.0.2.1", flags=["linkdown"]),
            dict(dev="tun0", gateway="10.0.0.1"),
            dict(dev="eth4", gateway="100.70.45.1", metric=50),
        ]
        self.assertEqual(link_probe.physical_device(routes), "eth4")
        with self.assertRaises(OSError):
            link_probe.physical_device(routes[:3])
        with patch.dict(os.environ, {"LINK_PHYSICAL_ROUTE": "0"}):
            self.assertIsNone(link_probe.workstation_device())
        profile = self.root / "nodes"
        config = self.root / "cfg"
        profile.write_text(json.dumps({"proxies": [{"tag": n} for n in link_probe.NODES]}))
        with patch.object(link_probe, "outbound", side_effect=lambda p, *_: p):
            link_probe.prepare_nodes(profile, "192.0.2.1", "example.org", "fixture", config, "eth4")
        data = json.loads(config.read_text())
        for ob in data["outbounds"]:
            self.assertEqual(ob["bind_interface"], "eth4")
        for ib in data["inbounds"]:
            self.assertEqual(ib["listen"], "127.0.0.1")

    def test_timer_passes_the_same_device_to_handshakes_and_nodes(self):
        with (
            patch.dict(os.environ, dict(STATE_DIRECTORY=str(self.root), LINK_IP="192.0.2.1",
                                        LINK_HOST="example.org", LINK_PROFILE="nodes",
                                        LINK_CORE="core")),
            patch.object(link_probe, "workstation_device", return_value="eth4"),
            patch.object(link_probe, "check", return_value={"tls443": 10}) as handshake,
            patch.object(link_probe, "verify_nodes", return_value={"vless": 30}) as nodes,
            patch.object(link_probe, "send") as send,
        ):
            link_probe.workstation()
        handshake.assert_called_once_with("192.0.2.1", "example.org", "eth4")
        nodes.assert_called_once_with("nodes", "core", "192.0.2.1", "example.org", "eth4")
        row = send.call_args.args[0][-1]
        self.assertEqual((row["tls443"], row["vless"]), (10, 30))

    def test_queue_survives_failure(self):
        with (
            patch.dict(
                os.environ,
                dict(
                    STATE_DIRECTORY=str(self.root),
                    LINK_IP="192.0.2.1",
                    LINK_HOST="example.org",
                    LINK_CORE="test",
                    LINK_PROFILE="test",
                ),
            ),
            patch.object(link_probe, "check", return_value={"tls443": -1}),
            patch.object(link_probe, "verify_nodes", return_value={}),
            patch.object(link_probe, "send", side_effect=OSError),
        ):
            with self.assertRaises(OSError):
                link_probe.workstation()
        self.assertEqual(
            json.loads((self.root / "pending.json").read_text())[0]["tls443"], -1
        )
