import importlib.util
from pathlib import Path
import unittest
from urllib.parse import urlsplit, parse_qs

spec = importlib.util.spec_from_file_location('lesson_mail', Path(__file__).with_name('notify-lessons.py'))
n = importlib.util.module_from_spec(spec)
spec.loader.exec_module(n)


class LessonMail(unittest.TestCase):
    def setUp(self):
        self.config = dict(SMTP_HOST='smtp.example.test', SMTP_USERNAME='owner', SMTP_PASSWORD='private-test-secret',
                           SMTP_FROM='sender@example.test', ALERT_TO='owner@example.test', ALERT_SITE='https://portal.example.test')
        self.job = dict(event='a'*64, claim='b'*64, lesson='c'*64, title='张量\n章节', path='vllm-learning/张量 & Q.md')
        self.calls = []
        self.messages = []

    def rpc(self, action, *args):
        self.calls.append((action, args))
        return self.job if action == 'claim' else None

    def test_completion_link_and_fixed_recipient(self):
        self.assertEqual(n.deliver(self.config, self.rpc, lambda m,c: self.messages.append(m)), 'accepted by SMTP server')
        msg = self.messages[0]
        self.assertEqual(msg['To'], 'owner@example.test')
        self.assertEqual(msg['Subject'], '[栖站] 笔记讲解与音频已生成')
        self.assertNotIn('private-test-secret', msg.as_string())
        link = next(line for line in msg.get_content().splitlines() if line.startswith('https://'))
        self.assertEqual(parse_qs(urlsplit(link).query), dict(note=[self.job['path']], listen=[self.job['lesson']]))
        self.assertEqual(self.calls[-1], ('ack', (self.job['event'], self.job['claim'])))
        n.deliver(self.config, self.rpc, lambda m,c: self.messages.append(m))
        self.assertEqual(self.messages[0]['Message-ID'], self.messages[1]['Message-ID'])

    def test_failure_retries_without_acknowledging(self):
        def fail(*args): raise OSError('SMTP unavailable')
        with self.assertRaises(OSError): n.deliver(self.config, self.rpc, fail)
        self.assertEqual(self.calls[-1], ('retry', (self.job['event'], self.job['claim'])))
        self.assertNotIn('ack', [c[0] for c in self.calls])

    def test_empty_queue_and_invalid_config_do_not_send(self):
        self.assertEqual(n.deliver(self.config, lambda *args: None, lambda *args: self.fail('unexpected email')), 'empty')
        for site in ['http://portal.example.test', 'https://user:password@portal.example.test', 'https://portal.example.test/path']:
            with self.assertRaises(ValueError): n.deliver(dict(self.config, ALERT_SITE=site), self.rpc)
        self.assertEqual(self.calls, [])


if __name__ == '__main__': unittest.main()
