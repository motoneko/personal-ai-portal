"""Offline transport fixture -> real ffmpeg MP3 under production resource caps."""
import base64
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import tempfile
from unittest.mock import patch
import qwen
import server

pcm = b''.join(struct.pack('<h', int(2000 * math.sin(i * 2 * math.pi * 440 / 24000))) for i in range(24000 * 12))
class Socket:
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def send(self, data):
        event = json.loads(data)
        if event['type'] == 'session.update': self.settings = event['session']
        if event['type'] == 'input_text_buffer.append': assert 'attention' in event['text']
    def recv(self, **kwargs): return next(self.events)
    def __init__(self):
        def events():
            yield json.dumps({'type': 'session.created'})
            yield json.dumps({'type': 'session.updated', 'session': self.settings})
            yield json.dumps({'type': 'response.audio.delta', 'delta': base64.b64encode(pcm).decode()})
            yield json.dumps({'type': 'response.done', 'response': {'status': 'completed'}})
            yield json.dumps({'type': 'session.finished'})
        self.events = events()

os.environ.update(DASHSCOPE_API_KEY='fixture-only', DASHSCOPE_REGION='singapore')
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    with patch('websockets.sync.client.connect', lambda *args, **kwargs: Socket()):
        data = server.render('GPU attention 与 KV cache。', folder)
    assert len(data) > 1000
    result = subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', str(folder / 'audio.mp3')])
    assert float(result) >= 12
    print('Neil protocol fixture, English preservation and real MP3 encoding passed')
