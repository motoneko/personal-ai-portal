import base64
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from guard import evaluate,reconcile
from guard_mail import deliver
from guard_proxy import patch
from guard_logrotate import patch as rotation_patch
from observatory_proxy import patch as audit_patch

ROOT=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('collector',Path(__file__).with_name('collect-audit.py'));collector=importlib.util.module_from_spec(spec);spec.loader.exec_module(collector)
class GuardTests(unittest.TestCase):
 def setUp(self):
  self.db=sqlite3.connect(':memory:');self.db.executescript('CREATE TABLE audit_events(id INTEGER PRIMARY KEY,at INT,kind TEXT,ip TEXT,route TEXT,method TEXT,status INT);CREATE TABLE login_bans(ip TEXT PRIMARY KEY,expires INT);'+(ROOT/'security_guard.sql').read_text());self.addCleanup(self.db.close);evaluate(self.db,10000)
 def event(self,at,action='probe-deny',ip='8.8.4.4',kind='probe',fp='a'*64):
  route='env-file' if kind=='probe' else 'other';cur=self.db.execute('INSERT INTO audit_events(at,kind,ip,route,method,status) VALUES(?,?,?,?,?,?)',(at,kind,ip,route,'GET',404));self.db.execute('INSERT INTO guard_events VALUES(?,?,?,?,?)',(cur.lastrowid,action,fp,'personal_ai_portal','scanner'));self.db.commit()
 def test_threshold_idempotence_escalation_and_counters(self):
  for i in range(3):self.event(10001+i)
  evaluate(self.db,10004);evaluate(self.db,10004)
  self.assertEqual(self.db.execute("SELECT expires-started FROM guard_incidents WHERE scope='web'").fetchall(),[(3600,)])
  self.assertEqual(self.db.execute("SELECT sum(count) FROM guard_daily WHERE kind='blocked'").fetchone()[0],3)
  for i in range(3):self.event(14000+i)
  evaluate(self.db,14003)
  self.assertEqual(self.db.execute("SELECT expires-started FROM guard_incidents WHERE scope='web' ORDER BY id").fetchall(),[(3600,),(86400,)])
 def test_login_denials_count_requests_not_throttle_episodes(self):
  for i in range(15):self.event(10001+i,'login-deny',kind='request_rejected')
  self.event(10002,'none',kind='global_throttle')
  self.event(10003,'none',kind='login_blocked')
  evaluate(self.db,10017)
  self.assertEqual(self.db.execute("SELECT sum(count) FROM guard_daily WHERE kind='blocked'").fetchone()[0],15)
 def test_distinct_paths_and_owner_errors(self):
  for i in range(40):self.event(10001,'none',kind='request_rejected',fp='a'*64)
  evaluate(self.db,10002);self.assertEqual(self.db.execute('SELECT count(*) FROM guard_incidents').fetchone()[0],0)
  for i in range(10):self.event(10003,'none',kind='request_rejected',fp=f'{i:064x}')
  evaluate(self.db,10004);self.assertEqual(self.db.execute("SELECT expires-started FROM guard_incidents WHERE scope='web'").fetchone()[0],60)
 def test_distinct_policies_do_not_hide_escalation(self):
  for i in range(30):self.event(10001,'none',kind='request_rejected',fp=f'{i:064x}')
  evaluate(self.db,10002)
  for i in range(3):self.event(10003+i)
  evaluate(self.db,10006)
  self.assertEqual(self.db.execute("SELECT reason,expires-started FROM guard_incidents WHERE scope='web' ORDER BY id").fetchall(),[('unknown-path-burst',60),('repeated-sensitive-probe',3600)])
 def test_shared_worker_and_stale_logs_not_banned(self):
  for ip in ('2a06:98c0:3600::103','127.0.0.1','8.8.8.8'):
   for i in range(3):self.event(10001+i,ip=ip)
  evaluate(self.db,11000);self.assertEqual(self.db.execute('SELECT count(*) FROM guard_incidents').fetchone()[0],0)
  for i in range(3):self.event(11001+i,ip='2a06:98c0:3600::103')
  evaluate(self.db,11004);self.assertEqual(self.db.execute('SELECT count(*) FROM guard_incidents').fetchone()[0],0)
 def test_recovery_only_removes_bound_incident_and_verifies_map(self):
  for at in (10001,10002,10003):self.event(at)
  evaluate(self.db,10004)
  old=self.db.execute("SELECT id FROM guard_incidents WHERE scope='web'").fetchone()[0]
  self.db.execute("UPDATE guard_incidents SET pending=1,review='false_positive' WHERE id=?",(old,))
  self.db.execute("INSERT INTO guard_incidents(ip,scope,reason,started,expires,evidence) VALUES('8.8.4.4','web','later',10005,16000,'{}')");self.db.commit()
  current={}
  def call(cmd):
   f=cmd.split()
   if f[0]=='show':return '\n'.join(f'0x123 {ip} {v}' for ip,v in current.items())
   if f[0]=='del':current.pop(f[3],None)
   else:current[f[3]]=f[4]
   return ''
  with tempfile.TemporaryDirectory() as d:
   reconcile(self.db,10006,call,str(Path(d)/'map'))
   self.assertEqual(current,{'8.8.4.4':'16000'});self.assertEqual(self.db.execute('SELECT released FROM guard_incidents WHERE id=?',(old,)).fetchone()[0],10006)
   reconcile(self.db,17000,call,str(Path(d)/'map'));self.assertFalse(current)
 def test_failed_map_does_not_acknowledge_recovery(self):
  for at in (10001,10002,10003):self.event(at)
  evaluate(self.db,10004);self.db.execute("UPDATE guard_incidents SET pending=1 WHERE scope='web'");self.db.commit()
  def fail(cmd):raise OSError('socket unavailable')
  with tempfile.TemporaryDirectory() as d:
   with self.assertRaises(OSError):reconcile(self.db,10005,fail,str(Path(d)/'map'))
  self.assertEqual(self.db.execute("SELECT pending,released FROM guard_incidents WHERE scope='web'").fetchone(),(1,0))
 def test_login_recovery_preserves_newer_ban_and_rearms_jail(self):
  self.db.execute("INSERT INTO guard_incidents(ip,scope,reason,started,expires,evidence,pending) VALUES('8.8.8.8','login','test',10000,14000,'{}',1)")
  self.db.execute("INSERT INTO login_bans VALUES('8.8.8.8',16000)");self.db.commit()
  forgotten=[]
  with tempfile.TemporaryDirectory() as d:
   reconcile(self.db,10005,lambda cmd:'',str(Path(d)/'map'),forgotten.append)
  self.assertEqual(forgotten,[]);self.assertEqual(self.db.execute('SELECT expires FROM login_bans').fetchone()[0],16000)
  self.db.execute('UPDATE guard_incidents SET expires=16000,released=0,pending=1');self.db.commit()
  with tempfile.TemporaryDirectory() as d:
   reconcile(self.db,10006,lambda cmd:'',str(Path(d)/'map'),forgotten.append)
  self.assertEqual(forgotten,['8.8.8.8']);self.assertEqual(self.db.execute('SELECT count(*) FROM login_bans').fetchone()[0],0)
 def test_parser_handles_malformed_method_without_losing_attack(self):
  line='portal_audit site=1 at=10000 ip=8.8.8.8 kind=probe route=env-file status=404 method='+base64.b64encode(b'GET]').decode()+' guard=probe-deny hash='+'a'*64+' backend=<NOSRV> agent='+base64.b64encode(b'bad\r\nforged').decode()+' end=1\n'
  event,meta=collector.metadata(line);self.assertEqual(event[4],'OTHER');self.assertNotIn('\n',meta[3]);self.assertIsNone(collector.metadata(line+'forged'))
  self.assertEqual(collector.metadata(line.replace('route=env-file','route=portal-login-api').replace('guard=probe-deny','guard=ip-deny'))[0][3],'portal-login-api')
  self.assertEqual(collector.metadata(line.replace('site=1','site=0'))[0][3],'unknown-host-probe')
  login=line.replace('route=env-file','route=portal-login-api').replace('guard=probe-deny','guard=none').replace('status=404','status=429')
  self.assertEqual(collector.metadata(login)[1][0],'login-deny')
 def test_rotation_patch_preserves_owner_hooks_and_is_idempotent(self):
  source='/var/log/portal-audit.log {\n size 20M\n create 0600 syslog adm\n postrotate\n  /usr/bin/systemctl kill -s HUP rsyslog.service\n endscript\n}\n'
  out=rotation_patch(source);self.assertEqual(rotation_patch(out),out);self.assertIn('su root root',out);self.assertIn('create 0600 syslog adm',out);self.assertIn('systemctl kill',out)
 def test_proxy_patch_is_scoped_and_idempotent(self):
  source='global\n'+''.join(f'frontend f{i}\n    mode http\n    acl vless_path path /private-test-transport\n    use_backend transport if vless_path\n' for i in range(3))+'backend transport\n    mode http\n'
  out=patch(audit_patch(source));self.assertEqual(patch(out),out);self.assertEqual(out.count('# portal guard v1'),3);self.assertIn('acl guard_exempt path /private-test-transport',out);self.assertIn('sub(txn.guard_now)',out);self.assertNotIn('%HU',out)
 def test_mail_content_delivery_retry_and_ack(self):
  v=dict(id=9,ip='8.8.8.8',scope='web',reason='repeated-sensitive-probe',started=10000,expires=13600,applied=True,location={'country':'测试','city':'城市'},token='guard.'+'a'*64,evidence={'policy':'guard-v1','threshold':'3/60','route':'env-file','agent':'scanner','count':3})
  calls=[];messages=[]
  def run(cmd,*args):calls.append((cmd,args));return [v] if cmd=='mail' else None
  cfg=dict(SMTP_HOST='smtp.test',SMTP_USERNAME='u',SMTP_PASSWORD='must-not-leak',SMTP_FROM='a@test',ALERT_TO='b@test',ALERT_SITE='https://portal.test')
  def fail(*args):raise OSError('smtp')
  with self.assertRaises(OSError):deliver(cfg,run,fail)
  self.assertNotIn('mail-ack',[x[0] for x in calls]);deliver(cfg,run,lambda m,c:messages.append(m))
  body=messages[0].get_content();self.assertIn('测试 / 城市',body);self.assertIn('env-file',body);self.assertIn('/recover/#guard.',body);self.assertIn('未申诉',body);self.assertNotIn('must-not-leak',messages[0].as_string());self.assertEqual(calls[-1],('mail-ack',('9',)))
