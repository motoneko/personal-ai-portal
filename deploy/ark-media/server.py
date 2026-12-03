"""Private Ark protocol adapter. Sub2API remains the authentication/billing boundary."""
import hmac
import json
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

IMAGES = {
    'gpt-image-seedream-5-5': 'doubao-seedream-5-5-261028',
    'gpt-image-seedream-5-0-flash': 'doubao-seedream-5-0-flash-260915',
}
VIDEOS = frozenset([
    'doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-5-260628',
    'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast-260128',
    'doubao-seedance-2-0-260128', 'doubao-seedance-1-0-pro-fast-251015',
])
TASKS = '/contents/generations/tasks'
MAX_BODY = 8 * 1024 * 1024
MAX_LOOKUP = 1024 * 1024


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class Bridge(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, address, token, ark_key, upstream='https://ark.cn-beijing.volces.com/api/v3'):
        if len(token) < 32 or not ark_key:
            raise ValueError('ARK_BRIDGE_TOKEN (at least 32 characters) and ARK_API_KEY required')
        self.token = token
        self.ark_key = ark_key
        self.upstream = upstream.rstrip('/')
        self.slots = threading.BoundedSemaphore(4)
        # No proxy environment or redirects: never forward the Ark secret to another host.
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        super().__init__(address, Handler)

    def process_request(self, request, client_address):
        if not self.slots.acquire(blocking=False):
            try:
                request.sendall(b'HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n')
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        # Never log prompts, task IDs, signed output URLs, credentials or tracebacks.
        pass

    def upstream_request(self, method, path, body=None):
        req = urllib.request.Request(self.upstream + path, data=body, method=method, headers={
            'Authorization': 'Bearer ' + self.ark_key,
            'Content-Type': 'application/json', 'Accept': 'application/json',
        })
        try:
            return self.opener.open(req, timeout=120)
        except urllib.error.HTTPError as response:
            return response


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.0'

    def setup(self):
        super().setup()
        self.connection.settimeout(30)
        self.started = False

    def log_message(self, *_args):
        pass

    def reply(self, status, body):
        raw = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.started = True
        self.wfile.write(raw)

    def error(self, status, message):
        self.reply(status, {'error': {'type': 'ark_bridge_error', 'message': message}})

    def forward(self, response):
        with response:
            if 300 <= response.code < 400:
                return self.error(502, 'Upstream redirects are not allowed')
            self.send_response(response.code)
            self.send_header('Content-Type', response.headers.get('Content-Type', 'application/json'))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.started = True
            # read1 forwards SSE chunks promptly and bounds memory for base64 images.
            while chunk := response.read1(16384):
                self.wfile.write(chunk)
                self.wfile.flush()

    def dispatch(self):
        try:
            return self.route()
        except (TimeoutError, urllib.error.URLError):
            if not self.started:
                self.error(504, 'Ark upstream timed out or could not be reached')
        except (ValueError, UnicodeError):
            if not self.started:
                self.error(400, 'Invalid JSON request or upstream lookup response')
        except (BrokenPipeError, ConnectionResetError):
            pass
        finally:
            self.close_connection = True

    def route(self):
        if self.command == 'GET' and self.path == '/healthz':
            return self.reply(200, {'ok': True})
        auth = self.headers.get('Authorization', '')
        if not hmac.compare_digest(auth.encode(), ('Bearer ' + self.server.token).encode()):
            return self.error(401, 'Invalid bridge credential')
        parsed = urllib.parse.urlsplit(self.path)
        if parsed.query or parsed.fragment:
            return self.error(400, 'Client query parameters are not supported')
        path = parsed.path
        for prefix in ['/api/v3', '/v1']:
            if path.startswith(prefix + '/'):
                path = path[len(prefix):]
                break
        if self.command == 'GET' and path == '/models':
            return self.reply(200, {'object': 'list', 'data': [
                {'id': m, 'object': 'model', 'owned_by': 'ark'} for m in [*IMAGES, *sorted(VIDEOS)]
            ]})
        if self.command == 'POST' and path in ['/images/generations', TASKS]:
            if self.headers.get('Transfer-Encoding'):
                return self.error(400, 'Use Content-Length, not chunked request encoding')
            lengths = self.headers.get_all('Content-Length', [])
            if len(lengths) != 1 or not lengths[0].isdigit():
                return self.error(411, 'A single Content-Length is required')
            size = int(lengths[0])
            if size > MAX_BODY:
                return self.error(413, 'Request exceeds 8 MiB')
            raw = self.rfile.read(size)
            if len(raw) != size:
                return self.error(400, 'Incomplete request')
            body = json.loads(raw)
            if not isinstance(body, dict) or not isinstance(body.get('model'), str):
                return self.error(400, 'A model is required')
            if path == '/images/generations':
                if body['model'] not in IMAGES:
                    return self.error(400, 'Unsupported image model alias')
                body['model'] = IMAGES[body['model']]
            elif body['model'] not in VIDEOS:
                return self.error(400, 'Unsupported video model')
            # Do not retry creation: it can create duplicate billable generations.
            return self.forward(self.server.upstream_request('POST', path, json.dumps(body).encode()))
        match = re.fullmatch(re.escape(TASKS) + r'/([A-Za-z0-9_-]{1,128})', path)
        if match and self.command in ['GET', 'DELETE']:
            response = self.server.upstream_request(self.command, path)
            if self.command != 'GET' or response.code != 404:
                return self.forward(response)
            # Keep the original 404 unless the filtered list contains exactly our task.
            with response:
                missing = response.read(MAX_LOOKUP + 1)
            query = urllib.parse.urlencode({'filter.task_ids': match[1], 'page_size': 1})
            with self.server.upstream_request('GET', TASKS + '?' + query) as lookup:
                if lookup.code != 200:
                    return self.error(404, 'Task not found')
                raw = lookup.read(MAX_LOOKUP + 1)
            if len(raw) > MAX_LOOKUP:
                return self.error(502, 'Upstream lookup response is too large')
            try:
                result = json.loads(raw)
            except (ValueError, UnicodeError):
                return self.error(502, 'Invalid upstream lookup response')
            items = result.get('items', []) if isinstance(result, dict) else []
            matches = [x for x in items if isinstance(x, dict) and x.get('id') == match[1]] if isinstance(items, list) else []
            if len(matches) == 1:
                return self.reply(200, matches[0])
            if len(missing) <= MAX_LOOKUP:
                try:
                    return self.reply(404, json.loads(missing))
                except ValueError:
                    pass
            return self.error(404, 'Task not found')
        # Never expose upstream task listing or arbitrary proxy routes.
        return self.error(404, 'Unsupported endpoint')

    do_GET = dispatch
    do_POST = dispatch
    do_DELETE = dispatch


if __name__ == '__main__':
    if os.environ.get('ARK_BRIDGE_HEALTHCHECK') == '1':
        with urllib.request.urlopen('http://127.0.0.1:8093/healthz', timeout=3) as resp:
            raise SystemExit(0 if resp.status == 200 else 1)
    Bridge(('0.0.0.0', 8093), os.environ.get('ARK_BRIDGE_TOKEN', ''), os.environ.get('ARK_API_KEY', '')).serve_forever()
