import copy
import io
import json
import os
import unittest
from unittest.mock import patch
import minimax

AUDIO = b'\xff\xfb' * 1200

def result():
    return {'base_resp': {'status_code': 0}, 'data': {'status': 2, 'audio': AUDIO.hex()},
            'extra_info': {'audio_format': 'mp3', 'audio_size': len(AUDIO)}}

class Response(io.BytesIO):
    status = 200

class Opener:
    def __init__(self, body): self.body = body; self.request = None
    def open(self, request, **kwargs):
        self.request = request
        return Response(self.body)

@patch.dict(os.environ, {'MINIMAX_API_KEY': 'private-test-key'})
class SpeechTests(unittest.TestCase):
    def test_exact_english_text_model_voice_and_auth(self):
        text = 'GPU attention KV cache 和 tensor shape。' * 60
        opener = Opener(json.dumps(result()).encode());output = io.BytesIO()
        minimax.synthesize(text, output, opener)
        payload = json.loads(opener.request.data)
        self.assertEqual(payload['text'], text)
        self.assertEqual(payload['model'], 'speech-2.8-hd')
        self.assertEqual(payload['voice_setting']['voice_id'], 'Chinese (Mandarin)_Male_Announcer')
        self.assertEqual(payload['language_boost'], 'auto')
        self.assertNotIn('pronunciation_dict', payload)
        self.assertEqual(opener.request.full_url, 'https://api.minimax.cn/v1/t2a_v2')
        self.assertEqual(opener.request.get_header('Authorization'), 'Bearer private-test-key')
        self.assertEqual(output.getvalue(), AUDIO)

    def test_reject_failure_truncation_format_and_invalid_audio(self):
        cases = []
        for parent, key, value in [('base_resp','status_code',1008), ('data','status',1),
                                  ('data','audio','not-hex'), ('data','audio',''),
                                  ('extra_info','audio_size',100), ('extra_info','audio_format','pcm')]:
            data = result();data[parent][key] = value;cases.append(json.dumps(data).encode())
        cases += [b'{invalid', b'null', b'{"base_resp":{"status_code":1004,"status_msg":"private-test-key"}}']
        for body in cases:
            output = io.BytesIO()
            with self.subTest(body=body[:60]):
                with self.assertRaisesRegex(ValueError, '^speech synthesis unavailable$'):
                    minimax.synthesize('hello', output, Opener(body))
                self.assertEqual(output.getvalue(), b'')

    def test_size_limits(self):
        for setting in ['MAX_AUDIO', 'MAX_RESPONSE']:
            with patch.object(minimax, setting, 100):
                with self.assertRaises(ValueError):
                    minimax.synthesize('hello', io.BytesIO(), Opener(json.dumps(result()).encode()))

    def test_missing_key_and_input_limits_do_not_connect(self):
        opener = Opener(b'')
        with patch.dict(os.environ, {'MINIMAX_API_KEY': ''}):
            with self.assertRaisesRegex(ValueError, 'credentials'):minimax.synthesize('hello', io.BytesIO(), opener)
        for text in ['', 'x'*3501, None]:
            with self.assertRaisesRegex(ValueError, 'invalid input'):minimax.synthesize(text, io.BytesIO(), opener)
        self.assertIsNone(opener.request)

    def test_redirects_are_not_followed(self):
        self.assertIsNone(minimax.NoRedirect().redirect_request(None, None, 302, 'redirect', {}, 'https://other.example'))

if __name__ == '__main__': unittest.main()
