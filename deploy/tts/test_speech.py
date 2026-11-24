import base64
import io
import json
import os
import unittest
from unittest.mock import patch
from qwen import synthesize, endpoint

SETTINGS = dict(voice='Neil', mode='server_commit', language_type='Auto', response_format='pcm', sample_rate=24000)

class Socket:
    def __init__(self, events):
        self.events, self.sent = iter(events), []
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def send(self, data): self.sent.append(json.loads(data))
    def recv(self, **kwargs): return json.dumps(next(self.events))

def events():
    return [dict(type='session.created'), dict(type='session.updated', session=SETTINGS),
            dict(type='response.audio.delta', delta=base64.b64encode(b'\x00\x01' * 2400).decode()),
            dict(type='response.done', response={'status': 'completed'}), dict(type='session.finished')]

@patch.dict(os.environ, {'DASHSCOPE_API_KEY': 'private-test-key', 'DASHSCOPE_REGION': 'singapore'})
class SpeechTests(unittest.TestCase):
    def run_speech(self, data, text='GPU 使用 attention，Q 的 shape 是八行。'):
        socket = Socket(data)
        def connect(url, **kwargs):
            self.assertEqual(url, 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen3-tts-flash-realtime')
            self.assertEqual(kwargs['additional_headers']['Authorization'], 'Bearer private-test-key')
            return socket
        output = io.BytesIO()
        synthesize(text, output, connect)
        return socket, output.getvalue()

    def test_english_preserved_and_neil_confirmed(self):
        text = 'GPU attention KV cache 和 tensor shape。' * 60
        socket, audio = self.run_speech(events(), text)
        self.assertEqual(''.join(e['text'] for e in socket.sent if e['type'] == 'input_text_buffer.append'), text)
        self.assertEqual(socket.sent[0]['session'], SETTINGS)
        self.assertEqual(socket.sent[-1]['type'], 'session.finish')
        self.assertEqual(len({e['event_id'] for e in socket.sent}), len(socket.sent))
        self.assertEqual(audio, b'\x00\x01' * 2400)

    def test_failure_never_returns_partial_audio(self):
        cases = []
        for status in ['failed', 'incomplete']:
            data = events(); data[3]['response']['status'] = status; cases.append(data)
        data = events(); data[1] = dict(type='session.updated', session={**SETTINGS, 'voice': 'Cherry'}); cases.append(data)
        data = events(); data[2]['delta'] = 'bad-base64!'; cases.append(data)
        cases += [events()[:-1], events()[:2] + [dict(type='session.finished')],
                  [dict(type='error', error={'message': 'private-test-key transcript'})],
                  [dict(code='AccessDenied.Unpurchased', message='private-test-key')]]
        for data in cases:
            with self.subTest(data=data):
                with self.assertRaisesRegex(ValueError, '^speech synthesis unavailable$'):
                    self.run_speech(data)

    def test_workspace_endpoint_is_official_and_region_bound(self):
        self.assertEqual(endpoint('beijing', 'ws-example'), 'wss://ws-example.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime')
        self.assertEqual(endpoint('singapore', 'ws-example'), 'wss://ws-example.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/realtime')
        for workspace in ['ws-x.evil.example', 'ws-x/path', 'ws-x@evil', 'https://evil']:
            with self.assertRaises(ValueError): endpoint('beijing', workspace)

    def test_audio_bound(self):
        with patch('qwen.MAX_PCM', 100):
            with self.assertRaises(ValueError): self.run_speech(events())

    def test_missing_key_and_invalid_region_do_not_connect(self):
        for env in [{'DASHSCOPE_API_KEY': ''}, {'DASHSCOPE_REGION': 'https://evil.example'}]:
            with patch.dict(os.environ, env):
                with self.assertRaisesRegex(ValueError, 'credentials or region'):
                    synthesize('hello', io.BytesIO(), lambda *a, **k: self.fail('must not connect'))

if __name__ == '__main__': unittest.main()
