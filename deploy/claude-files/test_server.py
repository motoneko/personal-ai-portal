import hashlib
import hmac
import http.client
import io
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.parse
import zipfile
from server import Server

PROJECT = '12345678-1234-1234-1234-123456789abc'
KEY = 'test-only-key-000000000000000000000000'
class FilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.project = self.root / PROJECT
        self.project.mkdir()
        (self.project / '产出.txt').write_text('你好 Claude\n', encoding='utf8')
        (self.project / '结果').mkdir()
        (self.project / '结果' / 'page.html').write_text('<script>alert(1)</script>')
        (self.project / '空目录').mkdir()
        (self.project / '.env').write_text('private')
        (self.project / 'node_modules').mkdir()
        (self.project / 'node_modules' / 'secret').write_text('private')
        (self.project / 'link').symlink_to('/etc/passwd')
        (self.project / 'dirlink').symlink_to(self.root, target_is_directory=True)
        os.link(self.project / '.env', self.project / 'hard')
        os.mkfifo(self.project / 'pipe')
        self.server = Server(('127.0.0.1', 0), self.root, KEY)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
    def tearDown(self):
        self.server.shutdown(); self.server.server_close()
        self.thread.join(); self.tmp.cleanup()
    def headers(self, path, method='GET'):
        stamp, nonce = str(int(time.time()*1000)), secrets.token_hex(32)
        message = '\n'.join([stamp, nonce, method, path, hashlib.sha256(b'').hexdigest()])
        return {'X-Claude-Time':stamp, 'X-Claude-Nonce':nonce, 'X-Claude-Signature':hmac.new(KEY.encode(),message.encode(),hashlib.sha256).hexdigest()}
    def request(self, action='files', path='', method='GET', headers=None, suffix=''):
        url = f'/projects/{PROJECT}/{action}?path={urllib.parse.quote(path, safe="")}' + suffix
        conn = http.client.HTTPConnection(*self.server.server_address, timeout=5)
        conn.request(method, url, headers=self.headers(url,method) if headers is None else headers)
        response = conn.getresponse()
        result = response.status, dict(response.getheaders()), response.read()
        conn.close()
        return result
    def test_listing_archive_download(self):
        status, _, body = self.request()
        self.assertEqual(status,200)
        entries=json.loads(body)['entries']
        self.assertEqual([e['name'] for e in entries], ['结果','空目录','产出.txt'] if '结果' < '空目录' else ['空目录','结果','产出.txt'])
        status, headers, body = self.request('download', '产出.txt')
        self.assertEqual(status,200); self.assertEqual(body,'你好 Claude\n'.encode())
        self.assertIn("filename*=UTF-8''",headers['Content-Disposition'])
        self.assertEqual(headers['Content-Type'],'application/octet-stream')
        self.assertEqual(headers['Cache-Control'],'no-store')
        status, _, body = self.request('archive')
        self.assertEqual(status,200)
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            self.assertEqual(set(archive.namelist()), {'产出.txt','结果/','结果/page.html','空目录/'})
            self.assertEqual(archive.read('结果/page.html'), b'<script>alert(1)</script>')
        status, headers, body = self.request('download','产出.txt','HEAD')
        self.assertEqual(status,200); self.assertEqual(body,b'')
        self.assertGreater(int(headers['Content-Length']),0)
    def test_paths_and_links(self):
        for path in ['../.env','/etc/passwd','结果/../../.env','结果\\foo','.env','node_modules/secret','link','dirlink/x','hard','pipe']:
            with self.subTest(path=path):
                self.assertIn(self.request('download',path)[0],(400,404))
        self.assertEqual(self.request('files','dirlink')[0],400)
        self.assertEqual(self.request('download','missing')[0],404)
        other='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
        (self.root/other).symlink_to(self.project,target_is_directory=True)
        with self.assertRaises(Exception):
            with self.server.artifacts.opened(other,'产出.txt'): pass
    def test_auth_and_query(self):
        self.assertEqual(self.request(headers={})[0],403)
        url=f'/projects/{PROJECT}/files?path='
        headers=self.headers(url)
        self.assertEqual(self.request(headers=headers)[0],200)
        self.assertEqual(self.request(headers=headers)[0],403)
        self.assertEqual(self.request(suffix='&offset=-1')[0],400)
        self.assertEqual(self.request(suffix='&path=foo')[0],400)
        self.assertEqual(self.request(suffix='&host=evil')[0],400)
        self.assertEqual(self.request(path='结果',headers=self.headers(url))[0],403)
    def test_pagination_limits(self):
        for i in range(105): (self.project/f'f{i:03}.txt').write_text('data')
        body=json.loads(self.request()[2])
        self.assertEqual(len(body['entries']),100); self.assertTrue(body['more'])
        second=json.loads(self.request(suffix='&offset=100')[2])
        self.assertEqual(len(second['entries']),8); self.assertFalse(second['more'])
        with patch('server.MAX_ARCHIVE',2): self.assertEqual(self.request('archive')[0],413)
        with patch('server.MAX_ENTRIES',2): self.assertEqual(self.request('archive')[0],413)
        with patch('server.MAX_FILE',2): self.assertEqual(self.request('download','产出.txt')[0],413)
        self.server.archives.acquire()
        try: self.assertEqual(self.request('archive')[0],429)
        finally: self.server.archives.release()

if __name__ == '__main__': unittest.main()

class ContextTest(unittest.TestCase):
    def test_only_visible_turns_from_selected_session(self):
        from server import Artifacts, conversation, Problem
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root) / ('-workspaces-' + PROJECT)
            folder.mkdir()
            file = folder / (PROJECT + '.jsonl')
            user = dict(type='user', sessionId=PROJECT, message=dict(role='user', content='问'))
            answer = dict(type='assistant', sessionId=PROJECT, message=dict(role='assistant', content=[
                dict(type='thinking', text='private'), dict(type='tool_use', text='private'),
                dict(type='text', text='答')]))
            items = [user, dict(user, isMeta=True), dict(user, sessionId='other'),
                     dict(user, isSidechain=True), answer]
            file.write_text(''.join(json.dumps(item)+'\n' for item in items)+'{"pending"')
            files = Artifacts(root)
            try:
                self.assertEqual(conversation(files, PROJECT, True), {'available': True})
                self.assertEqual(conversation(files, PROJECT)['messages'],
                                 [{'role':'user','text':'问'}, {'role':'assistant','text':'答'}])
                file.unlink()
                file.symlink_to('/etc/passwd')
                with self.assertRaises(Problem):
                    conversation(files, PROJECT)
            finally:
                files.close()
