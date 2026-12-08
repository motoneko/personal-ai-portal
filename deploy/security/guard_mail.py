"""Detailed incident digests; reuse the configured SMTP transport, never log tokens."""
import email.message
import email.utils
import json
import subprocess
import time
from urllib.parse import urlsplit
from notify import smtp_send

REASONS={'origin-check-rejected':'写请求来源校验拒绝','repeated-sensitive-probe':'连续敏感路径扫描','sensitive-path-denied':'敏感路径访问被拒绝','unknown-path-burst':'多路径高频扫描','password-brute-force':'密码暴力尝试','login-global-rate-limit':'登录全局限流'}
SCOPES={'web':'网站页面（保留 API、VPN、设备连接及邮件解封）','login':'新的密码登录','path':'仅此次敏感路径请求','alert':'告警 / 登录限流'}

def command(name,*args):
    r=subprocess.run(['/usr/bin/docker','exec','personal-ai-portal','/usr/local/bin/portal','security-guard-'+name,*args],capture_output=True,text=True,timeout=12,check=True)
    return json.loads(r.stdout) if r.stdout.strip() else None

def deliver(config, run=command, send=smtp_send):
    if any(not config.get(k) for k in ('SMTP_HOST','SMTP_USERNAME','SMTP_PASSWORD','SMTP_FROM','ALERT_TO')): return 'guard: SMTP unconfigured'
    site=config.get('ALERT_SITE','').rstrip('/')
    parsed=urlsplit(site)
    if parsed.scheme!='https' or not parsed.netloc or parsed.query or parsed.fragment: raise ValueError('HTTPS site required')
    rows=run('mail')
    if not rows:return 'guard: empty'
    m=email.message.EmailMessage();m['Subject']=f'[栖站安全] {len(rows)} 个策略事件 / 扫描、限流与封禁'
    m['From']=config['SMTP_FROM'];m['To']=config['ALERT_TO'];m['Date']=email.utils.formatdate(usegmt=True);m['Message-ID']=email.utils.make_msgid()
    stamp=lambda t:time.strftime('%Y-%m-%d %H:%M:%S UTC',time.gmtime(t))
    lines=[f'网站：{site}','以下为真实策略事件。IP 属地是 DB-IP 的近似定位，不代表攻击者的实际位置。','']
    for v in rows:
        geo=v.get('location') or {};e=v['evidence'];scope=v['scope'];hasban=scope in ('web','login')
        lines.extend([f"事件 #{v['id']} · {REASONS.get(v['reason'],v['reason'])}",f"来源 IP：{v['ip']}",f"属地：{geo.get('country','未知')} / {geo.get('city','未知')}",f"触发：{stamp(v['started'])}；到期：{stamp(v['expires'])}",f"影响范围：{SCOPES.get(scope,scope)}",f"策略：{e.get('policy')}；阈值：{e.get('threshold','未记录')}",f"处置：{e.get('action','未记录')}；入口同步：{'已确认' if v['applied'] else '无需入口 IP 封禁' if not hasban or scope=='login' else '等待同步（未确认生效）'}",f"命中次数：{e.get('count','—')}；不同路径数：{e.get('distinctPaths','—')}",f"证据时间：{stamp(e.get('first',v['started']))} 至 {stamp(e.get('last',v['started']))}",f"路径类别：{e.get('route','—')}；方法：{e.get('method','—')}；HTTP：{e.get('status','—')}；后端：{e.get('backend','—')}",f"User-Agent（客户端自报，可伪造）：{e.get('agent') or '未提供'}",''])
        lines.extend(['如属误封，打开链接后明确点击确认；将登记误封，并仅解除本次仍有效的封禁。' if hasban else '此事件没有整 IP 封禁。若为误报，可打开链接确认登记误报；不会关闭路径规则或全站限流。',site+'/portal-login/recover/#'+v['token'],'链接 7 天有效，请勿转发。邮件预览和打开链接不会执行解封。',''])
    lines.extend(['不操作按“未申诉 / 按约定视为非误封”统计；这不是独立证实为攻击。','完整统计与周报导出：'+site+'/security/','同一事件只通知一次；SMTP 失败重试，极少数确认失败可能重复发送。没有密码、请求正文、API key 或完整敏感 URL。'])
    m.set_content('\n'.join(lines));send(m,config);run('mail-ack',str(rows[-1]['id']))
    return 'guard: accepted by SMTP server'
