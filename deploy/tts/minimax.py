"""MiniMax MP3 synthesis: bounded, authenticated, no transcript rewriting."""
import json
import os
import urllib.request

ENDPOINT = 'https://api.minimax.cn/v1/t2a_v2'
MODEL = 'speech-2.8-hd'
VOICE = 'Chinese (Mandarin)_Male_Announcer'
MAX_AUDIO = 12 * 1024 * 1024
MAX_RESPONSE = MAX_AUDIO * 2 + 65536

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def synthesize(text, output, opener=None):
    if not isinstance(text, str) or not 1 <= len(text) <= 3500:
        raise ValueError('invalid input')
    key = os.environ.get('MINIMAX_API_KEY', '').strip()
    if not key:
        raise ValueError('speech credentials missing')
    payload = {
        'model': MODEL, 'text': text, 'stream': False, 'language_boost': 'auto',
        'voice_setting': {'voice_id': VOICE, 'speed': 1, 'vol': 1, 'pitch': 0},
        'audio_setting': {'sample_rate': 32000, 'bitrate': 128000, 'format': 'mp3', 'channel': 1},
    }
    request = urllib.request.Request(ENDPOINT, data=json.dumps(payload).encode(),
                                   headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
    if opener is None:
        opener = urllib.request.build_opener(NoRedirect)
    # No automatic retries: failed/cancelled requests may already be billable.
    try:
        with opener.open(request, timeout=900) as response:
            if response.status != 200:
                raise ValueError('HTTP failure')
            raw = response.read(MAX_RESPONSE + 1)
            if len(raw) > MAX_RESPONSE:
                raise ValueError('response too large')
        data = json.loads(raw)
        if data.get('base_resp', {}).get('status_code') != 0 or data.get('data', {}).get('status') != 2:
            raise ValueError('speech not completed')
        info = data.get('extra_info', {})
        if info.get('audio_format') != 'mp3':
            raise ValueError('unexpected audio format')
        encoded = data.get('data', {}).get('audio', '')
        if not isinstance(encoded, str) or len(encoded) > MAX_AUDIO * 2:
            raise ValueError('invalid audio')
        audio = bytes.fromhex(encoded)
        if not 1000 <= len(audio) <= MAX_AUDIO or info.get('audio_size') != len(audio):
            raise ValueError('incomplete audio')
        output.write(audio)
    except Exception:
        # Do not expose upstream response text, request data or credentials.
        raise ValueError('speech synthesis unavailable') from None
