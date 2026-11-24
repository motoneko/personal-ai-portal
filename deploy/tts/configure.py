"""Run from the server repository directory; secrets never enter shell history."""
import getpass
import os
import re
from pathlib import Path
import tempfile

region = input('百炼密钥地域 (beijing / singapore): ').strip()
if region not in {'beijing', 'singapore'}:
    raise SystemExit('地域无效，未保存')
workspace = input('业务空间 ID（ws- 开头；旧版密钥可留空）: ').strip()
if workspace and not re.fullmatch(r'ws-[a-z0-9]{1,64}', workspace):
    raise SystemExit('业务空间 ID 无效，未保存')
key = getpass.getpass('百炼 API Key（隐藏输入）: ').strip()
if not key or any(c.isspace() or c in "'\"$#\\" for c in key):
    raise SystemExit('密钥格式无效，未保存')
fd, temporary = tempfile.mkstemp(prefix='.env.voice.', dir='.')
try:
    with os.fdopen(fd, 'w') as output:
        output.write(f'DASHSCOPE_API_KEY={key}\nDASHSCOPE_REGION={region}\nDASHSCOPE_WORKSPACE={workspace}\n')
    os.replace(temporary, Path('.env.voice'))
finally:
    if os.path.exists(temporary): os.unlink(temporary)
print('已保存私密 .env.voice（权限 600）；服务尚未重启。')
