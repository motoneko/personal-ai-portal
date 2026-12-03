import http.client
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from server import Bridge, MAX_BODY, TASKS

TOKEN = 'test-bridge-token-' + 'x' * 32
ARK = 'test-upstream-credential'


class FakeArk(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def handle_call(self):
        raw = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        self.server.calls.append((self.command, self.path, dict(self.headers), raw))
        status, body, headers = self.server.responses.pop(0)
        self.send_response(status)
        for k, v in headers.items():
            self.send_header(k, v)
        self.end_headers()
        if callable(body):
            body(self)
        else:
            self.wfile.write(body if isinstance(body, bytes) else json.dumps(body).encode())
    do_GET = handle_call
    do_POST = handle_call
    do_DELETE = handle_call


class BridgeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ark = ThreadingHTTPServer(('127.0.0.1', 0), FakeArk)
        cls.bridge = Bridge(('127.0.0.1', 0), TOKEN, ARK,
                            'http://127.0.0.1:%s/api/v3' % cls.ark.server_port)
        for server in [cls.ark, cls.bridge]:
            threading.Thread(target=server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        for server in [cls.bridge, cls.ark]:
            server.shutdown()
            server.server_close()

    def setUp(self):
        self.ark.calls = []
        self.ark.responses = []

    def call(self, method, path, body=None, token=TOKEN, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.bridge.server_port, timeout=5)
        h = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'}
        h.update(headers or {})
        conn.request(method, path, json.dumps(body) if body is not None else None, h)
        response = conn.getresponse()
        raw = response.read()
        status = response.status
        conn.close()
        return status, json.loads(raw) if raw else None

    def queue(self, status, body, headers=None):
        self.ark.responses.append((status, body, headers or {'Content-Type': 'application/json'}))

    def test_image_rewrite_preserves_multimodal_fields_and_credentials(self):
        self.queue(200, {'data': [{'url': 'https://example.invalid/image.png'}]})
        body = {'model': 'gpt-image-seedream-5-5', 'image': ['data:image/png;base64,AA=='],
                'prompt': 'Edit', 'size': '2K', 'watermark': True, 'seed': 42}
        status, result = self.call('POST', '/api/v3/images/generations', body)
        self.assertEqual(status, 200)
        method, path, headers, raw = self.ark.calls[0]
        self.assertEqual((method, path), ('POST', '/api/v3/images/generations'))
        self.assertEqual(headers['Authorization'], 'Bearer ' + ARK)
        self.assertNotIn(TOKEN, str(headers))
        self.assertEqual(json.loads(raw), dict(body, model='doubao-seedream-5-5-261028'))
        self.assertEqual(len(result['data']), 1)

    def test_exact_task_fallback_preserves_usage_and_never_lists_other_tasks(self):
        task = {'id': 'cgt-own', 'status': 'succeeded', 'content': {'video_url': 'signed-output'},
                'usage': {'completion_tokens': 100}, 'model': 'doubao-seedance-2-5-260628'}
        self.queue(404, {'error': {'code': 'ResourceNotFound'}})
        self.queue(200, {'items': [{'id': 'cgt-other', 'content': {'video_url': 'secret'}}, task]})
        self.assertEqual(self.call('GET', '/api/v3' + TASKS + '/cgt-own'), (200, task))
        self.assertEqual(self.ark.calls[1][1], '/api/v3' + TASKS + '?filter.task_ids=cgt-own&page_size=1')

    def test_mismatch_duplicate_and_missing_lookup_do_not_leak(self):
        for items in [[{'id': 'other', 'secret': True}], [], [{'id': 'own'}, {'id': 'own'}]]:
            self.queue(404, {'error': {'code': 'ResourceNotFound'}})
            self.queue(200, {'items': items})
            status, body = self.call('GET', '/v1' + TASKS + '/own')
            self.assertEqual(status, 404)
            self.assertNotIn('secret', json.dumps(body))

    def test_malformed_fallback_is_an_upstream_failure(self):
        self.queue(404, {'error': 'missing'})
        self.queue(200, b'not JSON')
        self.assertEqual(self.call('GET', '/v1' + TASKS + '/own')[0], 502)

    def test_original_task_success_or_forbidden_never_falls_back(self):
        for code in [200, 403, 429, 500]:
            before = len(self.ark.calls)
            self.queue(code, {'status': 'running'} if code == 200 else {'error': 'original'})
            self.assertEqual(self.call('GET', '/v1' + TASKS + '/own')[0], code)
            self.assertEqual(len(self.ark.calls), before + 1)

    def test_creation_failure_is_never_retried_and_delete_has_no_fallback(self):
        self.queue(500, {'error': 'failed'})
        body = {'model': 'doubao-seedance-2-5-260628', 'content': [{'type': 'text', 'text': 'hello'}]}
        self.assertEqual(self.call('POST', '/api/v3' + TASKS, body)[0], 500)
        self.assertEqual(len(self.ark.calls), 1)
        self.queue(404, {'error': 'not found'})
        self.assertEqual(self.call('DELETE', '/api/v3' + TASKS + '/own')[0], 404)
        self.assertEqual(len(self.ark.calls), 2)

    def test_auth_path_model_and_size_fences(self):
        self.assertEqual(self.call('GET', '/v1/models', token='wrong')[0], 401)
        for path in ['/v1' + TASKS, '/v1' + TASKS + '?filter.task_ids=own',
                     '/v1' + TASKS + '/%2e%2e', '/v1/chat/completions']:
            self.assertIn(self.call('GET', path)[0], [400, 404])
        self.assertEqual(self.call('POST', '/v1/images/generations', {'model': 'arbitrary'})[0], 400)
        self.assertEqual(self.call('POST', '/v1/images/generations', {},
                                   headers={'Content-Length': str(MAX_BODY + 1)})[0], 413)
        self.assertEqual(self.ark.calls, [])

    def test_upstream_redirect_not_followed(self):
        self.queue(302, b'', {'Location': 'http://127.0.0.1:%s/stolen' % self.ark.server_port})
        status, _ = self.call('POST', '/v1/images/generations', {'model': 'gpt-image-seedream-5-5'})
        self.assertEqual(status, 502)
        self.assertEqual(len(self.ark.calls), 1)

    def test_streaming_delivers_before_upstream_finishes(self):
        release = threading.Event()
        first = b'data: {"partial":1}\n\n'
        def stream(handler):
            handler.wfile.write(first)
            handler.wfile.flush()
            release.wait(4)
            handler.wfile.write(b'data: [DONE]\n\n')
        self.queue(200, stream, {'Content-Type': 'text/event-stream'})
        conn = http.client.HTTPConnection('127.0.0.1', self.bridge.server_port, timeout=2)
        try:
            conn.request('POST', '/v1/images/generations', json.dumps({'model': 'gpt-image-seedream-5-5', 'stream': True}),
                         {'Authorization': 'Bearer ' + TOKEN})
            response = conn.getresponse()
            self.assertEqual(response.headers['Content-Type'], 'text/event-stream')
            self.assertEqual(response.read(len(first)), first)
            release.set()
            self.assertEqual(response.read(), b'data: [DONE]\n\n')
        finally:
            release.set()
            conn.close()

    def test_startup_requires_private_credentials(self):
        with self.assertRaises(ValueError):
            Bridge(('127.0.0.1', 0), '', ARK)
        with self.assertRaises(ValueError):
            Bridge(('127.0.0.1', 0), TOKEN, '')


if __name__ == '__main__':
    unittest.main()
