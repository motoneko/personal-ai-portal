#!/usr/bin/env python3
"""Deliver completed listening jobs using the existing private SMTP configuration."""
import email.message
import email.utils
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlencode, urlsplit

from notify import smtp_send


def command(action, *args):
    result = subprocess.run(
        ['/usr/bin/docker', 'exec', 'personal-ai-portal', '/usr/local/bin/portal',
         'lesson-mail-' + action, *args], capture_output=True, text=True, timeout=15, check=True)
    return json.loads(result.stdout) if action == 'claim' else None


def deliver(config, rpc=command, sender=smtp_send):
    required = ('SMTP_HOST', 'SMTP_USERNAME', 'SMTP_PASSWORD', 'SMTP_FROM', 'ALERT_TO', 'ALERT_SITE')
    if any(not config.get(key) for key in required):
        raise ValueError('Private SMTP configuration incomplete')
    site = config['ALERT_SITE'].rstrip('/')
    url = urlsplit(site)
    if url.scheme != 'https' or not url.hostname or url.username or url.password or url.path or url.query or url.fragment:
        raise ValueError('A canonical HTTPS origin is required')
    job = rpc('claim')
    if not job:
        return 'empty'
    for key in ('event', 'claim', 'lesson'):
        if not re.fullmatch('[a-f0-9]{64}', job.get(key, '')):
            raise ValueError('Invalid notification record')
    message = email.message.EmailMessage()
    message['Subject'] = '[栖站] 笔记讲解与音频已生成'
    message['From'] = config['SMTP_FROM']
    message['To'] = config['ALERT_TO']
    message['Date'] = email.utils.formatdate(usegmt=True)
    # Stable across retries, fresh for each new completed generation.
    message['Message-ID'] = '<lesson.' + job['event'] + '@' + url.hostname + '>'
    link = site + '/notes/?' + urlencode({'note': job['path'], 'listen': job['lesson']})
    message.set_content('讲解稿和音频都已生成，可以开始收听。\n\n'
                        + str(job['title'])[:500] + '\n\n' + link
                        + '\n\n打开后仍需登录栖站，点击播放即可收听。\n')
    try:
        sender(message, config)
    except Exception:
        rpc('retry', job['event'], job['claim'])
        raise
    rpc('ack', job['event'], job['claim'])
    return 'accepted by SMTP server'


def main():
    os.umask(0o077)
    directory = Path('/var/lib/personal-ai-portal-lesson-mail')
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'worker.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            print(deliver(os.environ))
        except Exception as exc:
            print('Lesson email delivery deferred; error type:', type(exc).__name__)
            raise SystemExit(1)


if __name__ == '__main__':
    main()
