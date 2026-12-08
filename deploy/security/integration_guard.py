"""Real HAProxy 2.8 checks in an isolated, network-disabled container."""
import http.client
import os
from pathlib import Path
import subprocess
import time
from guard_proxy import patch
from observatory_proxy import patch as audit_patch
from guard import runtime

Path('/etc/haproxy').mkdir(exist_ok=True)
Path('/etc/haproxy/portal-cloudflare.lst').write_text('203.0.113.0/24\n')
Path('/etc/haproxy/portal-guard.map').write_text('')
source='''global
    stats socket /tmp/guard.sock mode 600 level admin
    log stdout format raw local0
 defaults
    mode http
    timeout connect 2s
    timeout client 2s
    timeout server 2s
    log global
'''.replace('\n defaults','\ndefaults')
for i in range(3):
 source+=f'''frontend f{i}
    bind 127.0.0.1:{18080+i}
    mode http
    acl vless_path path /test-private-vpn
    use_backend transport if vless_path
    default_backend personal_ai_portal
'''
source+='''backend personal_ai_portal
    mode http
    http-request return status 200 content-type text/plain string "portal"
backend transport
    mode http
    http-request return status 200 content-type text/plain string "transport"
'''
Path('/tmp/guard.cfg').write_text(patch(audit_patch(source)))
subprocess.run(['haproxy','-c','-f','/tmp/guard.cfg'],check=True)
with open('/tmp/guard.log','w') as logs:
 p=subprocess.Popen(['haproxy','-db','-f','/tmp/guard.cfg'],stdout=logs,stderr=logs)
 try:
  for _ in range(50):
   if Path('/tmp/guard.sock').exists():break
   time.sleep(.1)
  def get(path,headers=None,port=18080):
   conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3);conn.request('GET',path,headers={'Host':'sg.996cjz.com',**(headers or {})});r=conn.getresponse();r.read();conn.close();return r.status
  for port in (18080,18081,18082):
   assert get('/.env',port=port)==404
   assert get('/wp-admin/',port=port)==404
   assert get('/.git/config',{'Upgrade':'websocket'},port)==404
  assert get('/notes/')==200
  assert not runtime('add map /etc/haproxy/portal-guard.map 127.0.0.1 '+str(int(time.time())+60),'/tmp/guard.sock').strip()
  assert get('/notes/')==429
  assert get('/notes/',{'CF-Connecting-IP':'8.8.8.8'})==429,'untrusted CF header bypass'
  for path in ('/v1/models','/test-private-vpn','/codex/agent/connect','/portal-login/recover/','/portal-api/guard-recovery/inspect','/portal-assets/access.js'):
   assert get(path)==200,path
  assert get('/notes/',{'Host':'other.test'})==200,'ban escaped website scope'
  assert not runtime('set map /etc/haproxy/portal-guard.map 127.0.0.1 '+str(int(time.time())-1),'/tmp/guard.sock').strip()
  assert get('/notes/')==200,'stale map must expire without collector'
  time.sleep(.2)
 finally:
  p.terminate();p.wait(timeout=5)
text=Path('/tmp/guard.log').read_text()
assert 'guard=probe-deny' in text and 'guard=ip-deny' in text
assert 'end=1' in text and 'method=R0VU' in text
assert '/test-private-vpn' not in text and '/.git/config' not in text
print('HAProxy: probes blocked; spoofing rejected; API/transport/recovery preserved; stale bans expire; logs sanitized')

# Reproduce Ubuntu's group-writable /var/log parent instead of depending on the
# global /etc/logrotate.conf (the audit service invokes its fragment directly).
import tempfile
import grp
from guard_logrotate import patch as rotation_patch
with tempfile.TemporaryDirectory() as folder:
    parent=Path(folder)/'logs';parent.mkdir();parent.chmod(0o775)
    os.chown(parent,0,grp.getgrnam('haproxy').gr_gid)
    logfile=parent/'audit.log';logfile.write_text('test audit evidence\n');logfile.chmod(0o600)
    config=Path(folder)/'rotation';state=Path(folder)/'state'
    source=f'{logfile} {{\n size 1\n rotate 1\n create 0600 root root\n}}\n'
    config.write_text(source)
    failed=subprocess.run(['logrotate','-f','--state',str(state),str(config)],capture_output=True,text=True)
    assert failed.returncode!=0 and 'insecure permissions' in failed.stderr
    config.write_text(rotation_patch(source,str(logfile)))
    subprocess.run(['logrotate','-f','--state',str(state),str(config)],check=True)
    assert logfile.exists() and (parent/'audit.log.1').read_text()=='test audit evidence\n'
    assert logfile.stat().st_mode & 0o777 == 0o600
print('Log rotation: group-writable parent reproduced; explicit identity preserves evidence and private file mode')
