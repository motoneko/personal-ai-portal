import unittest
from synthesize import sentences, spoken_text

class SpeechTextTests(unittest.TestCase):
    def test_acronyms_are_not_silently_dropped(self):
        text = spoken_text('GPU 使用 attention，Q 的 shape 是八行。')
        self.assertIn('注意力', text)
        self.assertIn('形状', text)
        self.assertIn('丘', text)
        self.assertNotRegex(text, '[A-Za-z]')
    def test_sentence_memory_bound(self):
        parts = list(sentences('输入矩阵。' + '长' * 1000))
        self.assertTrue(all(len(p) <= 70 for p in parts))
        self.assertEqual(''.join(parts), '输入矩阵。' + '长' * 1000)

if __name__ == '__main__':
    unittest.main()
