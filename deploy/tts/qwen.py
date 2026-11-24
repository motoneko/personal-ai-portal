"""Bounded Qwen realtime synthesis. No transcript rewriting or provider error logging."""
import base64
import json
import os
import re
import time
import uuid

ENDPOINTS = {
    'beijing': 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime',
    'singapore': 'wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime',
}
def endpoint(region, workspace=''):
    if region not in ENDPOINTS:
        raise ValueError('invalid speech region')
    if not workspace:
        return ENDPOINTS[region]
    if not re.fullmatch(r'ws-[a-z0-9]{1,64}', workspace):
        raise ValueError('invalid speech workspace')
    location = 'cn-beijing' if region == 'beijing' else 'ap-southeast-1'
    return f'wss://{workspace}.{location}.maas.aliyuncs.com/api-ws/v1/realtime'


MODEL = 'qwen3-tts-flash-realtime'
MAX_PCM = 48_000 * 900


def synthesize(text, output, connect=None):
    if not isinstance(text, str) or not 1 <= len(text) <= 3500:
        raise ValueError('invalid input')
    key = os.environ.get('DASHSCOPE_API_KEY', '').strip()
    region = os.environ.get('DASHSCOPE_REGION', '')
    if not key or region not in ENDPOINTS:
        raise ValueError('speech credentials or region missing')
    url = endpoint(region, os.environ.get('DASHSCOPE_WORKSPACE', '').strip())
    if connect is None:
        from websockets.sync.client import connect
    # Never retry automatically: a failed request may already be billable.
    try:
        with connect(url + '?model=' + MODEL,
                     additional_headers={'Authorization': 'Bearer ' + key},
                     open_timeout=20, close_timeout=5, max_size=2**20,
                     max_queue=4, proxy=None) as ws:
            stream(text, output, ws)
    except Exception:
        # Provider errors may contain credentials or input text.
        raise ValueError('speech synthesis unavailable') from None


def stream(text, output, ws):
    deadline = time.monotonic() + 900

    def receive():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ValueError('speech deadline exceeded')
        event = json.loads(ws.recv(timeout=min(90, remaining)))
        if not isinstance(event, dict) or event.get('type') == 'error' or 'code' in event:
            raise ValueError('speech provider error')
        return event

    def send(kind, **fields):
        ws.send(json.dumps({'event_id': str(uuid.uuid4()), 'type': kind, **fields}))

    if receive().get('type') != 'session.created':
        raise ValueError('session not created')
    settings = dict(voice='Neil', mode='server_commit', language_type='Auto',
                    response_format='pcm', sample_rate=24000)
    send('session.update', session=settings)
    event = receive()
    if event.get('type') != 'session.updated' or any(
            event.get('session', {}).get(k) != v for k, v in settings.items()):
        raise ValueError('unexpected voice configuration')
    # Exact original text, bounded frames; server_commit handles sentence boundaries.
    for start in range(0, len(text), 300):
        send('input_text_buffer.append', text=text[start:start + 300])
    send('session.finish')
    size, completed = 0, 0
    while True:
        event = receive()
        kind = event.get('type')
        if kind == 'response.audio.delta':
            data = base64.b64decode(event.get('delta', ''), validate=True)
            size += len(data)
            if size > MAX_PCM:
                raise ValueError('audio too large')
            output.write(data)
        elif kind == 'response.done':
            if event.get('response', {}).get('status') != 'completed':
                raise ValueError('incomplete speech')
            completed += 1
        elif kind == 'session.finished':
            if not completed or size < 2400 or size % 2:
                raise ValueError('incomplete audio')
            return
