"""Run in the server repository directory; the API key stays out of shell history."""
import getpass
import os
import tempfile

key = getpass.getpass('MiniMax 普通开放平台 API Key（隐藏输入）: ').strip()
if not key or any(c.isspace() or c in "'\"$#\\" for c in key):
    raise SystemExit('密钥格式无效，未保存')
fd, temporary = tempfile.mkstemp(prefix='.env.voice.', dir='.')
try:
    with os.fdopen(fd, 'w') as output:
        output.write(f'MINIMAX_API_KEY={key}\n')
    os.replace(temporary, '.env.voice')
finally:
    if os.path.exists(temporary): os.unlink(temporary)
print('已保存私密 .env.voice（权限 600）；服务尚未重启。')
