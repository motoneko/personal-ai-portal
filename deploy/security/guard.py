#!/usr/bin/env python3
"""Host-only policy evaluator and HAProxy runtime-map reconciler.

No firewall rules; API/agent/VPN routing remains independent. All evidence is
sanitized by HAProxy. Counters are durable and ingestion is transactional.
"""
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import socket
import sqlite3
import subprocess
import time

DB = '/var/lib/docker/volumes/personal-ai-portal_portal-data/_data/portal.db'
MAP = '/etc/haproxy/portal-guard.map'
SOCKET = '/run/haproxy/admin.sock'
SHARED = '2a06:98c0:3600::103'

def eligible(ip):
    try:
        a = ipaddress.ip_address(ip)
        return not (a.is_private or a.is_loopback or a.is_multicast or a.is_unspecified or str(a)==SHARED)
    except ValueError:
        return False

def incident(db, ip, scope, reason, at, duration, evidence):
    if db.execute("SELECT 1 FROM guard_incidents WHERE ip=? AND scope=? AND reason=? AND expires>? AND released=0",(ip,scope,reason,at)).fetchone():
        return
    db.execute('INSERT INTO guard_incidents(ip,scope,reason,started,expires,evidence) VALUES(?,?,?,?,?,?)',
               (ip,scope,reason,at,at+duration,json.dumps(evidence,ensure_ascii=False)))

def count(db, at, kind):
    day = (at+8*3600)//86400*86400-8*3600  # report timezone: Asia/Singapore
    db.execute('INSERT INTO guard_daily VALUES(?,?,1) ON CONFLICT(day,kind) DO UPDATE SET count=count+1',(day,kind))

def evaluate(db, now):
    with db:
        db.execute("INSERT OR IGNORE INTO guard_state VALUES('enabledAt',?)",(str(now),))
        enabled = int(db.execute("SELECT value FROM guard_state WHERE key='enabledAt'").fetchone()[0])
        cursor = db.execute("SELECT value FROM guard_state WHERE key='cursor'").fetchone()
        cursor = int(cursor[0]) if cursor else 0
        events = db.execute('''SELECT a.id,a.at,a.kind,a.ip,a.route,a.method,a.status,
          coalesce(g.action,''),coalesce(g.fingerprint,''),coalesce(g.backend,''),coalesce(g.agent,'')
          FROM audit_events a LEFT JOIN guard_events g ON a.id=g.id
          WHERE a.id>? ORDER BY a.id LIMIT 10000''',(cursor,)).fetchall()
        for eid,at,kind,ip,route,method,status,action,fp,backend,agent in events:
            cursor=eid
            if at<enabled:
                continue
            if action in ('probe-deny','ip-deny') or kind in ('login_blocked','global_throttle','origin_rejected'):
                count(db,at,'blocked')
                count(db,at,action or kind)
            # Never apply delayed logs as a new current ban. Still count the evidence.
            if at<now-120 or at>now+5 or not eligible(ip):
                continue
            ev=dict(policy='guard-v1',route=route,method=method,status=status,backend=backend,agent=agent,first=at,last=at)
            if kind=='ban':
                ban=db.execute('SELECT expires FROM login_bans WHERE ip=? AND expires>?',(ip,now)).fetchone()
                if ban:
                    failed=db.execute("SELECT count(*),min(at) FROM audit_events WHERE ip=? AND kind='login_failed' AND at BETWEEN ? AND ?",(ip,at-600,at)).fetchone()
                    ev.update(threshold='10 分钟内至少 6 次密码验证失败', action='仅禁止新的登录',count=failed[0],first=failed[1] or at,route='portal-login-api',method='POST',status=429)
                    incident(db,ip,'login','password-brute-force',at,ban[0]-at,ev)
            elif kind=='global_throttle':
                ev.update(threshold='全站每分钟超过 10 次登录验证',action='超出的登录验证请求限流；不是密码错误计数')
                incident(db,ip,'alert','login-global-rate-limit',at,600,ev)
            elif kind=='origin_rejected':
                ev.update(threshold='跨站来源或 JSON 内容类型校验失败',action='拒绝此次写请求，不封禁 IP')
                incident(db,ip,'alert','origin-check-rejected',at,3600,ev)
            if action=='probe-deny':
                # Once this exact rule has a live ban, repeated blocked requests
                # only increment counters; avoid quadratic window scans under load.
                if db.execute("SELECT 1 FROM guard_incidents WHERE ip=? AND scope='web' AND reason='repeated-sensitive-probe' AND released=0 AND expires>?",(ip,at)).fetchone():
                    continue
                n,first=db.execute("SELECT count(*),min(a.at) FROM audit_events a JOIN guard_events g ON a.id=g.id WHERE a.ip=? AND a.at BETWEEN ? AND ? AND g.action='probe-deny'",(ip,at-60,at)).fetchone()
                ev.update(count=n,first=first,threshold='60 秒内 3 次敏感路径探测',action='敏感路径请求立即返回 404')
                incident(db,ip,'path','sensitive-path-denied',at,3600,ev)
                if n>=3:
                    prior=db.execute("SELECT count(*) FROM guard_incidents WHERE ip=? AND scope='web' AND started>? AND expires<=? AND review!='false_positive'",(ip,at-30*86400,at)).fetchone()[0]
                    duration=(3600,86400,604800)[min(prior,2)]
                    ev['action']='网站访问封禁；API、VPN 和设备连接不受影响'
                    incident(db,ip,'web','repeated-sensitive-probe',at,duration,ev)
            elif kind=='request_rejected' and route=='other' and status in (401,404) and fp and backend=='personal_ai_portal':
                # Successful owner logins protect ordinary app failures, never sensitive-file probing.
                if db.execute("SELECT 1 FROM audit_events WHERE ip=? AND kind='login_success' AND at>?",(ip,at-7*86400)).fetchone():
                    continue
                n,distinct=db.execute('''SELECT count(*),count(DISTINCT g.fingerprint) FROM audit_events a JOIN guard_events g ON a.id=g.id
                    WHERE a.ip=? AND a.at BETWEEN ? AND ? AND a.route='other' AND a.status IN (401,404)
                    AND g.action='none' AND g.backend='personal_ai_portal' AND g.fingerprint!='-' ''',(ip,at-60,at)).fetchone()
                if n>=30 and distinct>=10:
                    prior=db.execute("SELECT count(*) FROM guard_incidents WHERE ip=? AND scope='web' AND started>? AND review!='false_positive'",(ip,at-86400)).fetchone()[0]
                    ev.update(count=n,distinctPaths=distinct,threshold='60 秒内 ≥30 次 401/404，涉及 ≥10 条不同未知路径',action='首次冷却 60 秒，重复扫描封禁 1 小时')
                    incident(db,ip,'web','unknown-path-burst',at,3600 if prior else 60,ev)
        db.execute("INSERT INTO guard_state VALUES('cursor',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(str(cursor),))
        db.execute('DELETE FROM guard_events WHERE id NOT IN (SELECT id FROM audit_events)')
        db.execute('DELETE FROM guard_tokens WHERE expires<?',(now,))
        db.execute("INSERT INTO guard_state VALUES('evaluatedAt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(str(now),))

def runtime(command, path=SOCKET):
    with socket.socket(socket.AF_UNIX) as s:
        s.settimeout(5)
        s.connect(path)
        s.sendall((command+'\n').encode())
        s.shutdown(socket.SHUT_WR)
        chunks=[]
        while True:
            chunk=s.recv(65536)
            if not chunk: break
            chunks.append(chunk)
            if sum(map(len,chunks))>4*1024*1024: raise RuntimeError('map too large')
    return b''.join(chunks).decode()

def forget_login(ip):
    subprocess.run(['/usr/bin/fail2ban-client','set','portal-login','unbanip',str(ipaddress.ip_address(ip))],capture_output=True,timeout=12,check=True)

def reconcile(db,now,call=runtime,map_path=MAP,forget=forget_login):
    # Fail2Ban's actionunban is deliberately a no-op after guard installation.
    # Forget jail state so a fresh attack can trigger another ban, then delete
    # only the exact SQLite expiry under the transaction below. A newer ban wins.
    for ip,expiry in db.execute("SELECT ip,expires FROM guard_incidents WHERE pending=1 AND released=0 AND scope='login'").fetchall():
        current=db.execute('SELECT expires FROM login_bans WHERE ip=?',(ip,)).fetchone()
        if current and current[0]==expiry:
            forget(ip)
    # BEGIN IMMEDIATE serializes confirmation vs map snapshots and login-bans.
    with db:
        db.execute('BEGIN IMMEDIATE')
        pending=db.execute("SELECT id,ip,scope,expires FROM guard_incidents WHERE pending=1 AND released=0").fetchall()
        for iid,ip,scope,expiry in pending:
            if scope=='login':
                # A later ban for the same IP must survive an older email.
                db.execute('DELETE FROM login_bans WHERE ip=? AND expires=?',(ip,expiry))
        desired={ip:str(exp) for ip,exp in db.execute("SELECT ip,max(expires) FROM guard_incidents WHERE scope='web' AND released=0 AND pending=0 AND expires>? GROUP BY ip",(now,))}
        raw=call('show map '+map_path)
        current={}
        for line in raw.splitlines():
            f=line.split()
            if len(f)==3 and f[0].startswith('0x'):
                current[str(ipaddress.ip_address(f[1]))]=f[2]
        if raw.strip() and not current and not raw.startswith('#'):
            raise RuntimeError('Cannot read enforcement map')
        # Persist first: a concurrent reload may only see the new desired policy.
        tmp=Path(map_path+'.tmp')
        tmp.write_text(''.join(f'{ip} {expiry}\n' for ip,expiry in sorted(desired.items())))
        tmp.chmod(0o600)
        os.replace(tmp,map_path)
        for ip in current.keys()-desired.keys():
            if call(f'del map {map_path} {ip}').strip(): raise RuntimeError('Map delete failed')
        for ip,value in desired.items():
            if current.get(ip)==value: continue
            verb='set' if ip in current else 'add'
            if call(f'{verb} map {map_path} {ip} {value}').strip(): raise RuntimeError('Map update failed')
        # Verify a reload or runtime failure did not leave a different effective map.
        verified={}
        for line in call('show map '+map_path).splitlines():
            f=line.split()
            if len(f)==3 and f[0].startswith('0x'): verified[str(ipaddress.ip_address(f[1]))]=f[2]
        if verified!=desired: raise RuntimeError('Enforcement map verification failed')
        db.execute("UPDATE guard_incidents SET applied=1 WHERE scope='web' AND pending=0 AND released=0 AND expires>?",(now,))
        db.execute("UPDATE guard_incidents SET released=?,pending=0 WHERE pending=1",(now,))
        db.execute("INSERT INTO guard_state VALUES('syncedAt',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",(str(now),))

def main():
    os.umask(0o077)
    with open('/var/lib/personal-ai-portal-security/guard.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        db=sqlite3.connect(DB,timeout=10)
        try:
            now=int(time.time())
            evaluate(db,now)
            reconcile(db,now)
        finally: db.close()

if __name__=='__main__':
    main()
