"""Private Piper sidecar: one job, no persistence, no request-content logging."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
import os
import select
import signal
import socket
import time
import subprocess
import sys
import tempfile
import threading

slot = threading.BoundedSemaphore(1)

def render(text, folder):
    stage = [sys.executable, '/app/synthesize.py']
    phonemes = subprocess.run(stage + ['phonemes'], input=json.dumps({'text': text}).encode(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=360, check=True).stdout
    wav, mp3 = folder / 'audio.wav', folder / 'audio.mp3'
    subprocess.run(stage + ['speak', str(wav)], input=phonemes, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=600, check=True)
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(wav), '-codec:a', 'libmp3lame', '-b:a', '64k', '-threads', '1', str(mp3)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60, check=True)
    if not 1000 <= mp3.stat().st_size <= 12 * 1024 * 1024:
        raise ValueError('invalid audio size')
    return mp3.read_bytes()

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, code, data, content='application/json'):
        self.send_response(code)
        self.send_header('Content-Type', content)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        try:
            self.wfile.write(data)
        except ConnectionError:
            pass

    def do_GET(self):
        self.reply(200 if self.path == '/health' else 404, b'{}')

    def do_POST(self):
        self.connection.settimeout(15)
        if self.path != '/speech':
            return self.reply(404, b'{}')
        try:
            size = int(self.headers.get('Content-Length', '0'))
            if not 0 < size <= 40000:
                raise ValueError()
            text = json.loads(self.rfile.read(size))['text']
            if not isinstance(text, str) or not 1 <= len(text) <= 3500:
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            return self.reply(400, b'{"error":"invalid input"}')
        if not slot.acquire(blocking=False):
            return self.reply(429, b'{"error":"busy"}')
        try:
            with tempfile.TemporaryDirectory() as directory:
                folder = Path(directory)
                (folder / 'input.json').write_text(json.dumps({'text': text}))
                process = subprocess.Popen([sys.executable, '/app/server.py', '--render', directory], start_new_session=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                try:
                    deadline = time.monotonic() + 1050
                    while process.poll() is None:
                        if time.monotonic() > deadline:
                            raise ValueError('synthesis timed out')
                        readable, _, _ = select.select([self.connection], [], [], .5)
                        if readable and not self.connection.recv(1, socket.MSG_PEEK):
                            raise ConnectionError('client cancelled')
                    if process.returncode != 0:
                        raise ValueError('synthesis failed')
                    data = (folder / 'result.mp3').read_bytes()
                finally:
                    # Includes phonemizer, voice inference and ffmpeg children.
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    process.wait()
            self.reply(200, data, 'audio/mpeg')
        except ConnectionError:
            pass
        except (subprocess.SubprocessError, OSError, ValueError):
            try:
                self.reply(503, b'{"error":"synthesis unavailable"}')
            except ConnectionError:
                pass
        finally:
            slot.release()

if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--render':
        folder = Path(sys.argv[2])
        data = render(json.loads((folder / 'input.json').read_text())['text'], folder)
        (folder / 'result.mp3').write_bytes(data)
    else:
        ThreadingHTTPServer(('0.0.0.0', 8092), Handler).serve_forever()
