import unittest
from synthesize import sentences, spoken_text, voice_chunks

class SpeechTextTests(unittest.TestCase):
    def test_acronyms_are_not_silently_dropped(self):
        text = spoken_text('GPU 使用 attention，Q 的 shape 是八行。')
        self.assertIn('注意力', text)
        self.assertIn('形状', text)
        self.assertIn('丘', text)
        self.assertNotRegex(text, '[A-Za-z]')
    def test_sentence_memory_bound(self):
        parts = list(sentences('输入矩阵。' + '长' * 1000))
        self.assertTrue(all(len(p) <= 30 for p in parts))
        self.assertEqual(''.join(parts), '输入矩阵。' + '长' * 1000)

    def test_phoneme_chunks_keep_complete_syllables(self):
        source = ['zh', 'ong', '1'] * 100 + ['。']
        chunks = list(voice_chunks([source]))
        self.assertEqual([p for chunk in chunks for p in chunk], source)
        self.assertTrue(all(sum(p in {'1','2','3','4','5'} for p in c) <= 28 for c in chunks))
        self.assertTrue(all(c[-1] in {'1','2','3','4','5'} for c in chunks[:-1]))

if __name__ == '__main__':
    unittest.main()
