"""Fixed-destination TLS/QUIC probes. In workstation mode also test real IPv4 nodes."""

import asyncio
import concurrent.futures
from contextlib import ExitStack
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import socket
import ssl
import subprocess
import tempfile
import time

HANDSHAKES = ("tls443", "tls8443", "quic8443")
NODES = ("vless", "ss", "vmess", "anytls", "hysteria2")
# A timeout counts as a failed attempt. A probe that could not run stays absent.
LIMIT = 6


def elapsed(action):
    start = time.monotonic()
    try:
        result = action()
        if result is not None:
            return result
    except (OSError, TimeoutError, ConnectionError, subprocess.SubprocessError):
        return -1
    return max(1, round(1000 * (time.monotonic() - start)))


def physical_device(routes):
    # WSL mirrors the desktop TUN as a regular ethN default route. Do not
    # send a direct measurement through a proxy that may itself use this VPS.
    choices = []
    for route in routes:
        dev = route.get("dev", "")
        if not re.fullmatch(r"(eth|en|wl)[a-z0-9_.-]{1,13}", dev):
            continue
        if not route.get("gateway") or "linkdown" in route.get("flags", []):
            continue
        if ipaddress.IPv4Address(route["gateway"]) in ipaddress.IPv4Network("198.18.0.0/15"):
            continue
        choices.append((route.get("metric", 0), dev))
    if not choices:
        raise OSError("No physical IPv4 gateway available.")
    return min(choices)[1]


def workstation_device():
    if os.environ.get("LINK_PHYSICAL_ROUTE") != "1":
        return None
    routes = subprocess.check_output(
        ["ip", "-j", "-4", "route", "show", "default"], timeout=3
    )
    return physical_device(json.loads(routes))


def tls(ip, host, port, device=None):
    ctx = ssl.create_default_context()
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(LIMIT)
        if device:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, device.encode())
        sock.connect((ip, port))
        with ctx.wrap_socket(sock, server_hostname=host):
            pass


async def quic(ip, host, device=None):
    from aioquic.asyncio import connect
    from aioquic.quic.configuration import QuicConfiguration

    config = QuicConfiguration(is_client=True, server_name=host, alpn_protocols=["h3"])
    start = time.monotonic()
    async with asyncio.timeout(LIMIT):
        if device:
            # aioquic.connect has no interface argument. Hand an already
            # bound datagram socket to its public asyncio protocol instead.
            from aioquic.asyncio.protocol import QuicConnectionProtocol
            from aioquic.quic.connection import QuicConnection

            with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, device.encode())
                sock.bind(("0.0.0.0", 0))
                transport, conn = await asyncio.get_running_loop().create_datagram_endpoint(
                    lambda: QuicConnectionProtocol(QuicConnection(configuration=config)),
                    sock=sock,
                )
                try:
                    conn.connect((ip, 8443))
                    await conn.wait_connected()
                    await conn.ping()
                    return max(1, round(1000 * (time.monotonic() - start)))
                finally:
                    conn.close()
                    transport.close()
        async with connect(ip, 8443, configuration=config) as conn:
            await conn.ping()
            return max(1, round(1000 * (time.monotonic() - start)))


def check(ip, host, device=None):
    # Literal addresses keep both probes independent of DNS and the CDN.
    ip = str(ipaddress.IPv4Address(ip))
    with concurrent.futures.ThreadPoolExecutor(3) as pool:
        tasks = [
            pool.submit(elapsed, lambda p=p: tls(ip, host, p, device)) for p in (443, 8443)
        ]
        tasks.append(pool.submit(elapsed, lambda: asyncio.run(quic(ip, host, device))))
        return dict(zip(HANDSHAKES, (f.result() for f in tasks)))


def outbound(proxy, ip, host):
    """Rebuild only the supported transports, never execute a profile or its plugins."""
    kind = proxy.get("type")
    port = 8443 if kind in ("anytls", "hysteria2") else 443
    if kind not in NODES or proxy.get("server") != ip or proxy.get("port") != port:
        return None
    obj = dict(tag=kind, type=kind, server=ip, server_port=port)
    if kind in ("anytls", "hysteria2"):
        if proxy.get("sni") != host:
            return None
        obj.update(password=proxy["password"])
    else:
        ws = proxy.get("plugin-opts" if kind == "ss" else "ws-opts", {})
        if not re.fullmatch(r"/[a-zA-Z0-9/_-]+", ws.get("path", "")):
            return None
        if kind == "ss":
            if (
                proxy.get("plugin") != "v2ray-plugin"
                or ws.get("host") != host
                or ws.get("mode") != "websocket"
                or not ws.get("tls")
                or ws.get("mux") is not False
            ):
                return None
            obj.update(
                type="shadowsocks",
                method=proxy["cipher"],
                password=proxy["password"],
                plugin="v2ray-plugin",
                plugin_opts="mode=websocket;host="
                + host
                + ";path="
                + ws["path"]
                + ";mux=0;tls",
            )
            return obj
        if (
            ws.get("headers", {}).get("Host") != host
            or proxy.get("servername") != host
            or proxy.get("network") != "ws"
            or not proxy.get("tls")
        ):
            return None
        obj.update(
            uuid=proxy["uuid"],
            transport=dict(type="ws", path=ws["path"], headers={"Host": host}),
        )
        if kind == "vmess":
            obj.update(security=proxy["cipher"], alter_id=proxy["alterId"])
    obj.update(tls={"enabled": True, "server_name": host})
    if kind == "vless" and proxy.get("client-fingerprint") == "chrome":
        obj["tls"]["utls"] = dict(enabled=True, fingerprint="chrome")
    return obj


def request(port, password):
    # Keep loopback credentials off the command line. No redirects or system proxy.
    cmd = [
        "curl",
        "-q",
        "--noproxy",
        "",
        "--proxy",
        f"socks5h://127.0.0.1:{port}",
        "--connect-timeout",
        "7",
        "--max-time",
        "10",
        "-s",
        "-o",
        "/dev/null",
        "-w",
        "%{http_code}",
        "--config",
        "-",
        "https://www.gstatic.com/generate_204",
    ]
    r = subprocess.run(
        cmd,
        input=f'proxy-user = "probe:{password}"\n',
        timeout=12,
        capture_output=True,
        text=True,
    )
    if r.returncode or r.stdout != "204":
        raise ConnectionError()


def prepare_nodes(profile, ip, host, password, path, device=None):
    if not re.fullmatch(r"[a-z0-9.-]+", host):
        raise ValueError()
    config = {
        "log": {"disabled": True},
        "inbounds": [],
        "outbounds": [],
        "route": {"rules": []},
    }
    selected = {}
    for proxy in json.loads(Path(profile).read_bytes())["proxies"]:
        ob = outbound(proxy, ip, host)
        if ob:
            selected.setdefault(ob["tag"], ob)
    if set(selected) != set(NODES):
        raise ValueError()
    # Releasing a port after each bind lets the OS reissue it in the same batch.
    # Reserve all listeners until the configuration is ready for handoff.
    ports = {}
    with ExitStack() as reserved:
        for name, ob in selected.items():
            sock = reserved.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            ports[name] = sock.getsockname()[1]
            if device:
                ob["bind_interface"] = device
            config["outbounds"].append(ob)
            config["inbounds"].append(
                dict(
                    type="socks",
                    tag=name + "-in",
                    listen="127.0.0.1",
                    listen_port=ports[name],
                    users=[dict(username="probe", password=password)],
                )
            )
            config["route"]["rules"].append(
                dict(inbound=[name + "-in"], action="route", outbound=name)
            )
        path.write_text(json.dumps(config))
    return ports


def verify_nodes(profile, binary, ip, host, device=None):
    password = secrets.token_hex(24)
    with tempfile.TemporaryDirectory(dir="/dev/shm") as tmp:
        path = Path(tmp) / "probe.json"
        ports = prepare_nodes(profile, ip, host, password, path, device)
        ready_port = next(reversed(ports.values()))
        with subprocess.Popen(
            [binary, "run", "-c", str(path)],
            cwd=tmp,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            env={"PATH": "/usr/bin:/bin"},
        ) as proc:
            try:
                for _ in range(40):
                    if proc.poll() is not None:
                        raise RuntimeError("Local probe exited before startup.")
                    try:
                        with socket.create_connection(("127.0.0.1", ready_port), 0.1):
                            break
                    except OSError:
                        time.sleep(0.05)
                else:
                    raise RuntimeError("Local probe startup timed out.")
                path.unlink()
                with concurrent.futures.ThreadPoolExecutor(3) as pool:
                    futures = {
                        k: pool.submit(elapsed, lambda v=v: request(v, password))
                        for k, v in ports.items()
                    }
                    results = {k: f.result() for k, f in futures.items()}
                    if proc.poll() is not None:
                        raise RuntimeError("Local probe exited during checks.")
                    return results
            finally:
                proc.terminate()
                try:
                    proc.wait(2)
                except subprocess.TimeoutExpired:
                    proc.kill()


def send(data):
    # No remote command is derived from samples. Host key checks and BatchMode are mandatory.
    target = os.environ["LINK_SSH"]
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", target):
        raise ValueError()
    cmd = [
        "ssh",
        "-T",
        "-oBatchMode=yes",
        "-oStrictHostKeyChecking=yes",
        "-oClearAllForwardings=yes",
        "-oConnectTimeout=8",
        "-oForwardAgent=no",
        target,
        "set -eu; cd /var/lib/qizhan-link-inbox; umask 027; "
        "f=$(mktemp .upload.XXXXXXXX); trap 'rm -f \"$f\"' EXIT; "
        'cat >"$f"; chmod 0640 "$f"; mv -f "$f" client.json',
    ]
    subprocess.run(
        cmd,
        input=json.dumps(data).encode(),
        capture_output=True,
        timeout=20,
        check=True,
    )


def workstation():
    os.umask(0o077)
    path = Path(os.environ["STATE_DIRECTORY"]) / "pending.json"
    pending = json.loads(path.read_bytes()) if path.exists() else []
    ip, host = os.environ["LINK_IP"], os.environ["LINK_HOST"]
    device = workstation_device()
    row = {"at": int(time.time()), **check(ip, host, device)}
    try:
        row.update(
            verify_nodes(
                os.environ["LINK_PROFILE"], os.environ["LINK_CORE"], ip, host, device
            )
        )
    except (OSError, KeyError, ValueError, TypeError, RuntimeError) as exc:
        # Profile paths, credentials and subprocess output stay out of the journal.
        detail = type(exc).__name__
        if isinstance(exc, OSError):
            detail += f" errno={exc.errno}"
        print(
            f"Node probe unavailable ({detail}). Reporting transport checks only.",
            flush=True,
        )
    pending = pending[-719:] + [row]
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(pending))
    tmp.replace(path)
    send(pending)
    # Overlap two runs so a collector restart does not drop the last observation.
    tmp.write_text(json.dumps(pending[-2:]))
    tmp.replace(path)


if __name__ == "__main__":
    try:
        workstation()
    except Exception:
        raise SystemExit("Probe failed or delivery deferred until next run.") from None
