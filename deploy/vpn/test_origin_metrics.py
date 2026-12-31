import unittest
from unittest.mock import patch

from origin_metrics import OriginMonitor, cdn_counters, parse_tunnel, summary

METRICS = """
process_start_time_seconds 11
cloudflared_tunnel_ha_connections 1
cloudflared_tunnel_server_locations{connection_id="1",edge_location="sin13"} 0
cloudflared_tunnel_server_locations{connection_id="1",edge_location="sin19"} 1
quic_client_total_connections 3
quic_client_smoothed_rtt{conn_index="1"} 2
quic_client_lost_packets{conn_index="1",reason="timeout"} 10
quic_client_lost_packets{conn_index="1",reason="reordering"} 3
quic_client_sent_bytes{conn_index="1"} 1.23e+04
quic_client_receive_bytes{conn_index="1"} 200
"""


class OriginTest(unittest.TestCase):
    def test_tunnel(self):
        a = parse_tunnel(METRICS)
        self.assertEqual(a, {("1", "SIN19", 11, 3): (2000, 200, 12300, 13)})
        for replacement in ("seconds 12", "connections 7", "sin08"):
            key = {
                "seconds 12": "seconds 11",
                "connections 7": "connections 3",
                "sin08": "sin19",
            }[replacement]
            other = parse_tunnel(METRICS.replace(key, replacement))
            self.assertNotIn("events", summary(other, a, 10))
        with self.assertRaises(ValueError):
            parse_tunnel(METRICS.replace("sin19", "bad.secret"))

    @patch("origin_metrics.Path.read_text", return_value="192.0.2.0/24\n2001:db8::/32")
    @patch(
        "origin_metrics.subprocess.check_output",
        return_value="0 0 [::]:443 [2001:db8::a]:9876 sk:abc rtt:5.11/0.12 bytes_received:10 bytes_sent:120 retrans:0/6\n",
    )
    def test_cdn(self, command, _):
        self.assertEqual(cdn_counters(), {"abc": (5110, 10, 120, 6)})
        self.assertIn(
            "sport = :443 and ( dst 192.0.2.0/24 or dst 2001:db8::/32 )",
            command.call_args.args[0],
        )

    def test_new_missing_and_reset(self):
        now = {"a": (6000, 110, 203, 3), "b": (1200, 13, 8, 0), "c": (0, 4, 2, 2)}
        prev = {"a": (5000, 10, 3, 1), "b": (500, 40, 0, 0)}
        self.assertEqual(
            summary(now, prev, 10),
            dict(
                count=3, medianUs=3600, peakUs=6000, rx=10, tx=20, sampled=1, events=2
            ),
        )
        for old, gap in [({}, 10), (prev, 30), (prev, 2)]:
            self.assertNotIn("tx", summary(now, old, gap))
        self.assertEqual(summary({}, prev, 10), {"count": 0})

    @patch("origin_metrics.cdn_counters", return_value={})
    @patch(
        "origin_metrics.tunnel_counters",
        side_effect=[parse_tunnel(METRICS), OSError(), parse_tunnel(METRICS)],
    )
    def test_independent_sources(self, *_):
        m = OriginMonitor()
        self.assertEqual(m.sample()["tunnel"]["sites"], ["SIN19"])
        self.assertEqual(m.sample(), {"cdn": {"count": 0}})
        self.assertNotIn("events", m.sample()["tunnel"])
