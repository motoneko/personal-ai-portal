#!/usr/bin/env python3
"""Private, read-only project artifacts. No Claude home/state mounts or model calls."""
import contextlib
import hashlib
import hmac
import http.server
import json
import os
import re
import stat
import tempfile
import threading
import time
import urllib.parse
import zipfile

MAX_FILE = 512 * 1024 * 1024
MAX_ARCHIVE = 128 * 1024 * 1024
MAX_ENTRIES = 2000
SKIP = {'node_modules', '__pycache__', 'venv'}
ROUTE = re.compile(r'^/projects/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})/(files|download|archive)$')

class Problem(Exception):
    def __init__(self, code, message): self.code, self.message = code, message

def visible(name):
    return bool(name) and not name.startswith('.') and name not in SKIP and not any(ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF for c in name) and '\\' not in name

def parts(path):
    if not path: return []
    values = path.split('/')
    if len(path) > 4096 or len(values) > 32 or any(not visible(p) or p in ('.', '..') for p in values):
        raise Problem(400, '文件路径无效或不允许下载')
    return values

class Artifacts:
    def __init__(self, root):
        self.root = os.open(root, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    def close(self): os.close(self.root)
    @contextlib.contextmanager
    def opened(self, project, path, directory=False):
        values = [project] + parts(path)
        fd = os.dup(self.root)
        try:
            for index, name in enumerate(values):
                flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
                if index < len(values) - 1 or directory: flags |= os.O_DIRECTORY
                child = os.open(name, flags, dir_fd=fd)
                os.close(fd); fd = child
            info = os.fstat(fd)
            if not (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
                raise Problem(400, '仅支持普通项目文件与目录')
            yield fd, info
        except FileNotFoundError: raise Problem(404, '文件或项目不存在，请刷新列表')
        except OSError: raise Problem(400, '文件不可读取或包含不支持的链接')
        finally: os.close(fd)
    def listing(self, project, path, offset):
        with self.opened(project, path, True) as (fd, _):
            entries = []
            with os.scandir(fd) as scan:
                for count, item in enumerate(scan):
                    if count >= 10000: raise Problem(413, '目录条目过多，请选择更小的输出目录')
                    if not visible(item.name): continue
                    try: info = os.stat(item.name, dir_fd=fd, follow_symlinks=False)
                    except FileNotFoundError: continue
                    is_dir = stat.S_ISDIR(info.st_mode)
                    if not is_dir and not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1): continue
                    entries.append({'name': item.name, 'directory': is_dir, 'size': 0 if is_dir else info.st_size, 'modified': int(info.st_mtime * 1000)})
            entries.sort(key=lambda e: (not e['directory'], e['name'].casefold(), e['name']))
            return {'path': path, 'entries': entries[offset:offset+100], 'more': offset+100 < len(entries), 'offset': offset, 'total': len(entries)}
    def archive(self, project, path):
        temp = tempfile.TemporaryFile()
        count, total = 0, 0
        try:
            with self.opened(project, path, True) as (root, _), zipfile.ZipFile(temp, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
                def walk(fd, prefix='', depth=0):
                    nonlocal count, total
                    if depth > 32: raise Problem(413, '目录层级过深')
                    with os.scandir(fd) as scan:
                        for item in scan:
                            count += 1
                            if count > MAX_ENTRIES: raise Problem(413, '打包最多支持 2000 个条目，请进入子目录后下载')
                            if not visible(item.name): continue
                            info = os.stat(item.name, dir_fd=fd, follow_symlinks=False)
                            name = prefix + item.name
                            if stat.S_ISDIR(info.st_mode):
                                child = os.open(item.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                                try:
                                    archive.writestr(name + '/', b'')
                                    walk(child, name + '/', depth+1)
                                finally: os.close(child)
                            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                                child = os.open(item.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
                                try:
                                    before = os.fstat(child)
                                    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1: raise Problem(409, '文件已变化，请刷新后重试')
                                    total += before.st_size
                                    if total > MAX_ARCHIVE: raise Problem(413, '目录原始内容超过 128 MiB，请下载单个文件或更小的目录')
                                    with archive.open(name, 'w') as output:
                                        remaining = before.st_size
                                        while remaining:
                                            chunk = os.read(child, min(65536, remaining))
                                            if not chunk: raise Problem(409, '文件仍在写入，请完成后重试')
                                            output.write(chunk); remaining -= len(chunk)
                                    after = os.fstat(child)
                                    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns): raise Problem(409, '文件仍在写入，请完成后重试')
                                finally: os.close(child)
                walk(root)
            temp.seek(0)
            return temp
        except Exception:
            temp.close(); raise

def conversation(files, session, probe=False):
    # Only top-level project sessions, never subagents or linked files.
    for project in os.listdir(files.root):
        if not re.fullmatch(r'-workspaces-[a-f0-9-]{36}', project):
            continue
        try:
            with files.opened(project, session + '.jsonl') as (fd, info):
                if probe:
                    return {"available": True}
                if info.st_size > 256 << 20:
                    raise Problem(413, '会话记录超过 256 MiB')
                with os.fdopen(os.dup(fd), 'rb') as stream:
                    return read_messages(stream, session)
        except Problem as error:
            if error.code != 404:
                raise
    return {'messages': []}


def read_messages(stream, session):
    messages = []
    remaining = 3 << 20
    truncated = False
    while True:
        line = stream.readline(2 << 20)
        if not line:
            break
        if not line.endswith(b'\n') and len(line) == 2 << 20:
            while line and not line.endswith(b'\n'):
                line = stream.readline(2 << 20)
            truncated = True
            continue
        try:
            item = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(item, dict) or item.get('sessionId') != session or any(
                item.get(k) for k in ('isSidechain', 'isMeta', 'isCompactSummary', 'toolUseResult')):
            continue
        role = item.get('type')
        msg = item.get('message')
        if role not in ('user', 'assistant') or not isinstance(msg, dict) or msg.get('role') != role:
            continue
        content = msg.get('content')
        if isinstance(content, list):
            content = '\n'.join(x['text'] for x in content if isinstance(x, dict)
                                and x.get('type') == 'text' and isinstance(x.get('text'), str))
        if not isinstance(content, str) or not content.strip() or content.startswith(('<local-command-', '<command-name>', '<system-reminder>', '<task-notification>')):
            continue
        entry = {'role': role, 'text': content}
        remaining -= len(json.dumps(entry, ensure_ascii=False).encode()) + 2
        if remaining < 0 or len(messages) >= 10000:
            truncated = True
            break
        messages.append(entry)
    return {'messages': messages, 'truncated': truncated}


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    def __init__(self, address, root, key, context_only=False):
        self.context_only = context_only
        if len(key) < 32: raise ValueError('CLAUDE_GATEWAY_KEY required')
        self.artifacts = Artifacts(root)
        self.key = key.encode()
        self.nonces = {}; self.lock = threading.Lock(); self.downloads = threading.BoundedSemaphore(2); self.archives = threading.BoundedSemaphore(1)
        super().__init__(address, Handler)
    def server_close(self):
        super().server_close(); self.artifacts.close()

class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args): pass
    def setup(self):
        super().setup(); self.connection.settimeout(120)
    def authenticate(self):
        stamp, nonce, sig = (self.headers.get(n, '') for n in ['X-Claude-Time', 'X-Claude-Nonce', 'X-Claude-Signature'])
        if not re.fullmatch(r'\d{13}', stamp) or abs(time.time()*1000-int(stamp)) > 30000 or not re.fullmatch(r'[a-f0-9]{64}', nonce) or not re.fullmatch(r'[a-f0-9]{64}', sig): raise Problem(403, '仅允许栖站访问')
        message = '\n'.join([stamp, nonce, self.command, self.path, hashlib.sha256(b'').hexdigest()])
        if not hmac.compare_digest(hmac.new(self.server.key, message.encode(), hashlib.sha256).hexdigest(), sig): raise Problem(403, '签名无效')
        with self.server.lock:
            self.server.nonces = {n:t for n,t in self.server.nonces.items() if t > time.time()-30}
            if nonce in self.server.nonces: raise Problem(403, '请求已使用')
            if len(self.server.nonces) >= 10000: raise Problem(429, '请求过多')
            self.server.nonces[nonce] = time.time()
    def headers_for(self, length, filename=None):
        self._started = True
        self.send_response(200)
        self.send_header('Content-Type', 'application/octet-stream' if filename else 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(length)); self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if filename: self.send_header('Content-Disposition', "attachment; filename*=UTF-8''" + urllib.parse.quote(filename, safe=''))
        self.end_headers()
    def send_file(self, fd, size, name):
        if size > MAX_FILE: raise Problem(413, '单个文件最多支持 512 MiB')
        self.headers_for(size, name)
        if self.command == 'HEAD': return
        while size:
            chunk = os.read(fd, min(size, 65536))
            if not chunk: break
            self.wfile.write(chunk); size -= len(chunk)
    def do_HEAD(self): self.do_GET()
    def do_GET(self):
        self._started = False
        try:
            if self.path == '/health':
                self.headers_for(2)
                if self.command != 'HEAD': self.wfile.write(b'{}')
                return
            self.authenticate()
            if self.server.context_only:
                match = re.fullmatch(r'/sessions/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})/context(\?probe=1)?', self.path)
                if not match or self.command != 'GET':
                    raise Problem(404, '接口不存在')
                if not self.server.archives.acquire(False):
                    raise Problem(429, '正在读取会话，请稍后重试')
                try:
                    result = conversation(self.server.artifacts, match[1], bool(match[2]))
                    data = json.dumps(result, ensure_ascii=False).encode()
                    self.headers_for(len(data))
                    self.wfile.write(data)
                finally:
                    self.server.archives.release()
                return
            url = urllib.parse.urlsplit(self.path); match = ROUTE.fullmatch(url.path)
            if not match: raise Problem(404, '接口不存在')
            query = urllib.parse.parse_qs(url.query, keep_blank_values=True)
            if set(query)-{'path','offset'} or any(len(v)!=1 for v in query.values()): raise Problem(400, '请求参数无效')
            project, action = match.groups(); path = query.get('path',[''])[0]; parts(path)
            if action == 'files':
                try: offset = int(query.get('offset',['0'])[0])
                except ValueError: raise Problem(400, '分页无效')
                if offset < 0 or offset > 10000: raise Problem(400, '分页无效')
                data = json.dumps(self.server.artifacts.listing(project,path,offset), ensure_ascii=False).encode()
                self.headers_for(len(data))
                if self.command != 'HEAD': self.wfile.write(data)
            else:
                if not self.server.downloads.acquire(False): raise Problem(429, '已有下载任务，请稍后重试')
                try:
                    if action == 'download':
                        with self.server.artifacts.opened(project,path) as (fd, info): self.send_file(fd,info.st_size,path.split('/')[-1])
                    else:
                        if not self.server.archives.acquire(False): raise Problem(429, '已有目录正在打包，请稍后重试')
                        try:
                            with self.server.artifacts.archive(project,path) as temp: self.send_file(temp.fileno(),os.fstat(temp.fileno()).st_size,(path.split('/')[-1] or 'project-'+project[:8])+'.zip')
                        finally: self.server.archives.release()
                finally: self.server.downloads.release()
        except (BrokenPipeError, ConnectionResetError, TimeoutError): pass
        except Exception as e:
            if self._started:
                self.close_connection = True
                return
            code, message = (e.code,e.message) if isinstance(e,Problem) else (409,'文件已变化或无法读取，请刷新后重试')
            body=json.dumps({'error':message},ensure_ascii=False).encode()
            self.send_response(code); self.send_header('Content-Type','application/json; charset=utf-8'); self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(body)));self.end_headers()
            if self.command != 'HEAD': self.wfile.write(body)

if __name__ == '__main__':
    context_only = os.environ.get('CLAUDE_CONTEXT_ONLY') == '1'
    root = '/transcripts' if context_only else os.environ.get('CLAUDE_FILES_ROOT','/workspaces')
    Server(('0.0.0.0',8093), root, os.environ.get('CLAUDE_GATEWAY_KEY',''), context_only).serve_forever()
