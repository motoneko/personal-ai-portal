"""Real HAProxy sockets: upgrade, full duplex, PROXY provenance and route isolation."""
import socket
import socketserver
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from configure_tunnel import transform
from test_tunnel import FIXTURE


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(5)
        data = b''
        while b'\r\n\r\n' not in data:
            part = self.request.recv(4096)
            if not part: return
            data += part
        self.request.sendall(b'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n')
        while True:
            data = self.request.recv(4096)
            if not data: return
            self.request.sendall(data)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def request(port, path, host='tunnel.996cjz.com', upgrade=True, proxy=False):
    s = socket.create_connection(('127.0.0.1', port), timeout=3)
    data = f'GET {path} HTTP/1.1\r\nHost: {host}\r\n'.encode()
    if upgrade: data += b'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n'
    data += b'CF-Connecting-IP: 203.0.113.9\r\nX-Portal-Client-IP: 203.0.113.9\r\n\r\n'
    if proxy: data = b'PROXY TCP4 192.0.2.4 127.0.0.1 50000 9081\r\n'+data
    s.sendall(data)
    response = b''
    while b'\r\n\r\n' not in response:
        part = s.recv(4096)
        if not part: break
        response += part
    return s, response


servers = [Server(('127.0.0.1', port), Echo) for port in [18082, 18083]]
for server in servers: threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with tempfile.TemporaryDirectory() as tmp:
        config = Path(tmp)/'haproxy.cfg'
        config.write_text(transform(FIXTURE))
        subprocess.run(['haproxy', '-c', '-f', str(config)], check=True)
        process = subprocess.Popen(['haproxy', '-db', '-f', str(config)], stdout=subprocess.DEVNULL)
        try:
            for _ in range(40):
                try:
                    with socket.create_connection(('127.0.0.1', 9080), timeout=.2): break
                except OSError: time.sleep(.05)
            for port in [9080, 18080, 9081]:
                for path in ['/ss-fixture', '/vless-fixture']:
                    s, headers = request(port, path, proxy=port==9081)
                    with s:
                        assert b'101 Switching Protocols' in headers, (port, headers)
                        if port==9081: assert b'x-test-client: 192.0.2.4' in headers.lower(), headers
                        for payload in [b'first client message', b'next bidirectional message']:
                            s.sendall(payload)
                            reply = b''
                            while len(reply)<len(payload): reply += s.recv(len(payload)-len(reply))
                            assert reply == payload
            for path,host,upgrade in [('/', 'sg.996cjz.com', True),
                                      ('/portal-api/session','sg.996cjz.com',False),
                                      ('/v1/models','sg.996cjz.com',False),
                                      ('/ss-fixture','attacker.invalid',True),
                                      ('/vless-fixture','tunnel.996cjz.com',False)]:
                s, headers = request(9080,path,host,upgrade)
                with s: assert b'404' in headers.split(b'\r\n')[0],headers
            try:
                s, headers = request(9081,'/ss-fixture')
                with s: assert b'101' not in headers
            except ConnectionResetError: pass
            print('PASS: both Tunnel protocols, duplex bytes, existing mux, PROXY client IP, private-route isolation')
        finally:
            process.terminate();process.wait(timeout=5)
finally:
    for server in servers: server.shutdown();server.server_close()
