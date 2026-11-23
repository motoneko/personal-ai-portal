"""Build-time only, pinned upstream revisions and model hashes."""
import hashlib
from pathlib import Path
import tarfile
from urllib.request import urlretrieve

root = Path('/models')
root.mkdir(exist_ok=True)

def fetch(url, path, expected=None):
    urlretrieve(url, path)
    if expected and hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError('model checksum mismatch')

base = 'https://huggingface.co/rhasspy/piper-voices/resolve/e9c8a39444359388adaa94255becb37a5a2b8e51/zh/zh_CN/chaowen/medium/'
fetch(base+'zh_CN-chaowen-medium.onnx',root/'voice.onnx','83a5268616ad0aa2d3e2b67158824b5e23b24e0973473ce28859c059457b824e')
fetch(base+'zh_CN-chaowen-medium.onnx.json',root/'voice.onnx.json','48477042ba5f07dc1f10ac535a25f21bb6a0f9c40581d2f6d0ce5f51a1d347a6')
fetch(base+'MODEL_CARD',root/'MODEL_CARD')
fetch('https://huggingface.co/datasets/rhasspy/piper-checkpoints/resolve/75145195cb7fcfbc5b4daf5b32cc3f9a80a09f5b/zh/zh_CN/_resources/g2pw.tar.gz',root/'g2pw.tar.gz')
with tarfile.open(root/'g2pw.tar.gz') as tar:
    tar.extractall(root/'g2pW', filter='data')
(root/'g2pw.tar.gz').unlink()
# Piper's archive has a g2pW directory. Load tokenizer locally, never fetch at runtime.
tok = root/'tokenizer'
tok.mkdir(exist_ok=True)
for name in ['vocab.txt','tokenizer_config.json','config.json']:
    fetch('https://huggingface.co/google-bert/bert-base-chinese/resolve/8f23c25b06e129b6c986331a13d8d025a92cf0ea/'+name,tok/name)
p=root/'g2pW'/'config.py'
p.write_text(p.read_text().replace("model_source = 'bert-base-chinese'", "model_source = '/models/tokenizer'"))
