#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python3 guard_logrotate.py
install -m 0755 guard.py /opt/personal-ai-portal-security/guard.py
install -m 0644 guard_mail.py /opt/personal-ai-portal-security/guard_mail.py
install -m 0755 notify.py collect-audit.py /opt/personal-ai-portal-security/
# Preserve SMTP credentials and the existing login/recovery infrastructure.
install -d -m 0755 /etc/systemd/system/portal-audit.service.d /etc/systemd/system/portal-audit.timer.d
cat >/etc/systemd/system/portal-audit.service.d/guard.conf <<'UNIT'
[Service]
ExecStartPost=
ExecStartPost=/usr/bin/python3 /opt/personal-ai-portal-security/guard.py
ExecStartPost=/usr/sbin/logrotate --state /var/lib/personal-ai-portal-security/audit-logrotate.status /etc/logrotate.d/portal-audit
TimeoutStartSec=55
UNIT
cat >/etc/systemd/system/portal-audit.timer.d/guard.conf <<'UNIT'
[Timer]
OnUnitActiveSec=
OnUnitActiveSec=10
AccuracySec=1
UNIT
# Detailed incident notifications replace the older generic duplicate emails.
sed -i 's@ && python3 /opt/personal-ai-portal-security/notify.py enqueue login-ban <ip>@@' /etc/fail2ban/action.d/portal-ban.conf
# SQLite expiry releases natural bans; explicit review uses a version-bound delete.
# An unconditional actionunban would otherwise remove a newer ban on the same IP.
sed -i 's@actionunban = .*@actionunban = /usr/bin/true@' /etc/fail2ban/action.d/portal-ban.conf
# Keep global-throttle audit events; the incident worker sends their detailed alerts.
sed -i 's@actionban = .*@actionban = /usr/bin/true@' /etc/fail2ban/action.d/portal-alert.conf
python3 - <<'PY'
from pathlib import Path
from guard_proxy import patch
import sqlite3,time
import subprocess
p=Path('/etc/haproxy/haproxy.cfg');old=p.read_text();new=patch(old)
db=sqlite3.connect('/var/lib/docker/volumes/personal-ai-portal_portal-data/_data/portal.db',timeout=10)
with db:
    result=db.execute("INSERT OR IGNORE INTO guard_state VALUES('enabledAt',?)",(str(int(time.time())),))
    if result.rowcount:
        cursor=db.execute('SELECT coalesce(max(id),0) FROM audit_events').fetchone()[0]
        db.execute("INSERT OR IGNORE INTO guard_state VALUES('cursor',?)",(str(cursor),))
db.close()
m=Path('/etc/haproxy/portal-guard.map')
if not m.exists():m.write_text('');m.chmod(0o600)
if new!=old:
    backup=Path('/etc/haproxy/haproxy.cfg.before-guard')
    if backup.exists():raise SystemExit('Guard backup exists; inspect deployment state')
    backup.write_text(old);backup.chmod(0o600)
    try:
        p.write_text(new)
        subprocess.run(['haproxy','-c','-f',str(p)],check=True)
        subprocess.run(['systemctl','reload','haproxy'],check=True)
    except Exception:
        p.write_text(old)
        subprocess.run(['systemctl','reload','haproxy'],check=False)
        raise
PY
systemctl daemon-reload
fail2ban-client reload
systemctl restart portal-audit.timer
systemctl start portal-audit.service
