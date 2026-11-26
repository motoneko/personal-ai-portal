"""Offline provider fixture with real MP3 decode/re-encode under resource caps."""
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch
import server

os.environ['MINIMAX_API_KEY'] = 'fixture-only'
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    source = folder / 'fixture.mp3'
    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12', '-ar', '32000', '-ac', '1', '-codec:a', 'libmp3lame', '-b:a', '128k', str(source)], check=True)
    audio = source.read_bytes()
    class Response(io.BytesIO): status = 200
    class Opener:
        def open(self, request, **kwargs):
            data = json.loads(request.data)
            assert data['text'] == 'GPU attention 与 KV cache。'
            assert data['model'] == 'speech-2.8-hd'
            assert data['voice_setting']['voice_id'] == 'Chinese (Mandarin)_Male_Announcer'
            return Response(json.dumps({'base_resp': {'status_code': 0}, 'data': {'status': 2, 'audio': audio.hex()}, 'extra_info': {'audio_format': 'mp3', 'audio_size': len(audio)}}).encode())
    with patch('minimax.urllib.request.build_opener', return_value=Opener()):
        data = server.render('GPU attention 与 KV cache。', folder)
    assert len(data) > 1000
    duration = subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', str(folder / 'audio.mp3')])
    assert float(duration) >= 12
    print('MiniMax protocol, English preservation and real MP3 validation passed')
