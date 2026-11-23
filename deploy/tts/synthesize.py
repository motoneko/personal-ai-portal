"""Bounded, sequential Piper stages. No network or private files needed at runtime."""
import json
import os
from pathlib import Path
import re
import sys

MODEL = Path(os.environ.get('TTS_MODEL_DIR', '/models'))

def spoken_text(text):
    terms = {'transformer': '变换器', 'attention': '注意力', 'softmax': '归一化指数函数', 'token': '词元', 'tokens': '词元', 'batch': '批次', 'tensor': '张量', 'shape': '形状', 'reshape': '重塑形状', 'hidden': '隐藏', 'dimension': '维度', 'query': '查询', 'key': '键', 'value': '值', 'cache': '缓存', 'python': '派森语言', 'pytorch': '派托奇框架'}
    names = ['诶','比','西','迪','伊','艾弗','吉','艾尺','艾','杰','开','艾勒','艾姆','恩','欧','皮','丘','阿尔','艾斯','提','优','维','达布流','艾克斯','歪','贼德']
    def word(match):
        token = match.group(0)
        return terms.get(token.lower(), '、'.join(names[ord(c.lower())-97] for c in token))
    return re.sub(r'[A-Za-z]+', word, text)

def sentences(text):
    # Keep inference memory bounded even when the lecture omits punctuation.
    for part in re.findall(r'[^。！？；，、\n]+[。！？；，、\n]?', text):
        for start in range(0, len(part), 30):
            yield part[start:start + 30]

def phonemes(text):
    from piper.phonemize_chinese import ChinesePhonemizer
    p = ChinesePhonemizer(MODEL / 'g2pW')
    p.g2p.batch_size = 1
    return [s for part in sentences(spoken_text(text)) for s in p.phonemize(part)]

def voice_chunks(items):
    # A character bound alone is insufficient: number expansion and phonemes
    # change duration, which determines VITS activation memory. Bound complete
    # pinyin syllables as well, without cutting an initial/final/tone group.
    for sentence in items:
        chunk, syllables = [], 0
        for phoneme in sentence:
            chunk.append(phoneme)
            if phoneme in {'1', '2', '3', '4', '5'}:
                syllables += 1
            if syllables >= 28:
                yield chunk
                chunk, syllables = [], 0
        if chunk:
            yield chunk

def speak(items, output):
    import numpy as np
    import onnxruntime as ort
    import wave
    from piper import PiperVoice
    from piper.config import PiperConfig, SynthesisConfig
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    config = PiperConfig.from_dict(json.loads((MODEL / 'voice.onnx.json').read_text()))
    voice = PiperVoice(config=config, session=ort.InferenceSession(str(MODEL / 'voice.onnx'), sess_options=options, providers=['CPUExecutionProvider']))
    with wave.open(output, 'wb') as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(config.sample_rate)
        total = 0
        for sentence in voice_chunks(items):
            if not sentence:
                continue
            audio = voice.phoneme_ids_to_audio(voice.phonemes_to_ids(sentence), SynthesisConfig())
            total += len(audio)
            if total > config.sample_rate * 1200:
                raise ValueError('audio exceeds twenty minutes')
            peak = np.max(np.abs(audio))
            if peak > 1e-8:
                audio = audio / peak
            wav.writeframes((np.clip(audio, -1, 1) * 30000).astype('<i2').tobytes())
            wav.writeframes(bytes(int(config.sample_rate * .16) * 2))

if __name__ == '__main__':
    data = json.load(sys.stdin)
    if sys.argv[1] == 'phonemes':
        json.dump(phonemes(data['text']), sys.stdout)
    elif sys.argv[1] == 'speak':
        speak(data, sys.argv[2])
    else:
        raise SystemExit('unknown stage')
