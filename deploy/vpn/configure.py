"""Render the monitored listeners from private, existing settings. No secrets in git."""
import copy
import ipaddress
import json
import os
import pathlib
import re

ROOT = pathlib.Path("/etc")
BACKENDS = {
    "xray_vless": ("vless-ws", 10000),
    "ss_websocket": ("ss-ws", 10080),
    "qizhan_vmess": ("vmess-ws-raw", 10081),
}


def render_core(current, deployment, ss, secret, probe_ip="192.0.2.1"):
    config = copy.deepcopy(current)
    if "experimental" in config or len(secret) < 32:
        raise ValueError("Unexpected controller configuration")
    tags = {v["tag"] for v in config["inbounds"]}
    if tags != {"vmess-ws", "anytls", "hysteria2"}:
        raise ValueError("Expected existing VMess, AnyTLS and Hysteria2 listeners")
    config["experimental"] = {"clash_api": {
        "external_controller": "127.0.0.1:16109", "secret": secret}}
    config["route"]["rules"].insert(0, {"action": "sniff", "timeout": "250ms"})
    config["route"]["rules"].insert(0, {
        "network": "udp", "ip_cidr": [str(ipaddress.IPv4Address(probe_ip)) + "/32"],
        "port_range": ["16110:16125"], "action": "route", "outbound": "direct",
        "override_address": "127.0.0.1",
    })
    for tag, port, spec in [
        ("ss-ws", 16101, {"type": "shadowsocks", "method": ss["method"],
                          "password": ss["password"], "network": "tcp"}),
        ("vless-ws", 16102, {"type": "vless", "users": [{"uuid": deployment["client_uuid"]}]}),
        ("vmess-ws-raw", 16103, {"type": "vmess",
                                 "users": [{"uuid": deployment["extra_protocols"]["vmess"]["uuid"]}]}),
        ("ss-tcp", 16104, {"type": "shadowsocks", "method": ss["method"],
                           "password": ss["password"], "network": "tcp"}),
    ]:
        config["inbounds"].append(dict(spec, tag=tag, listen="127.0.0.1", listen_port=port))
    return config


def render_routes(text):
    for name, (tag, port) in BACKENDS.items():
        pattern = rf'(?ms)(^backend {name}\n(?:(?!^\S).)*?)^(    server \w+ 127\.0\.0\.1:{port} check)$'
        headers = f"""    acl vpn_edge src -f /etc/haproxy/portal-cloudflare.lst
    acl vpn_tunnel fe_name cloudflared_vpn
    http-request set-header X-Qz-Protocol {tag}
    http-request set-header X-Qz-Route direct
    http-request set-header X-Qz-Route cdn if vpn_edge
    http-request set-header X-Qz-Route backbone if vpn_tunnel
    http-request set-header X-Qz-IP %[src]
    http-request set-header X-Qz-IP %[req.hdr_ip(CF-Connecting-IP)] if vpn_edge || vpn_tunnel
    option httpchk GET /ready
    http-check expect status 200,400,404,426
    server measured 127.0.0.1:16100 check inter 3s fall 2 rise 2
"""
        text, n = re.subn(pattern, lambda m: m[1] + headers + m[2] + ' backup', text)
        if n != 1:
            raise ValueError(f"Unexpected HAProxy backend {name}")
    needle = "    server shadowsocks 127.0.0.1:8388 check\n"
    if text.count(needle) != 1:
        raise ValueError("Missing SS backend")
    return text.replace(needle, "    server measured 127.0.0.1:16104 check\n"+needle.rstrip()+" backup\n")


if __name__ == "__main__":
    os.umask(0o077)
    read = lambda file: json.loads((ROOT/file).read_text())
    secret = pathlib.Path("controller").read_text().strip()
    config = render_core(read("qizhan-extra-proxies/config.json"),
                         read("x-ui/vpn-deployment.json"),
                         read("shadowsocks-libev/config.json"), secret, os.environ["VPN_PROBE_IP"])
    pathlib.Path("core.json").write_text(json.dumps(config))
    pathlib.Path("haproxy.cfg").write_text(render_routes((ROOT/"haproxy/haproxy.cfg").read_text()))
