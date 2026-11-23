"""Public worst-case regression fixture; never put real notes in CI."""
import json
from pathlib import Path
import subprocess
import tempfile
from server import render

# Dense text without sentence delimiters plus expansions that exceed the source
# character count. Short, well-punctuated examples missed the production OOM.
text = '输入矩阵有八行，每行代表一个词元。' + '张量维度矩阵乘法输入输出并行计算' * 32 + '，GPU attention 12345678901234567890。'
with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    data = render(text, folder)
    assert len(data) > 1000
    mp3 = folder / 'audio.mp3'
    info = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', str(mp3)]))
    assert float(info['format']['duration']) > 10
    events = dict(line.split() for line in Path('/sys/fs/cgroup/memory.events').read_text().splitlines())
    assert int(events['oom_kill']) == 0
    print('Offline bounded Chinese MP3 passed:', len(data), 'bytes; no OOM')
