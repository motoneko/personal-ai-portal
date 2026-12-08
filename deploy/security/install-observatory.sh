#!/bin/sh
set -eu
cd "$(dirname "$0")"
install -d -m 755 /opt/personal-ai-portal-security
install -m 755 collect-audit.py update-geoip.py /opt/personal-ai-portal-security/
install -d -m 700 /var/lib/personal-ai-portal-security
# Ubuntu drops rsyslog to syslog; /var/log may be root-owned and mode 0755.
# Pre-create the private destination without truncating an existing audit log.
if [ ! -e /var/log/portal-audit.log ]; then
    install -o syslog -g adm -m 600 /dev/null /var/log/portal-audit.log
fi
chown syslog:adm /var/log/portal-audit.log
chmod 600 /var/log/portal-audit.log
cat > /etc/rsyslog.d/48-portal-audit.conf <<'CONF'
if ($programname startswith 'haproxy') and ($msg contains 'portal_audit ') then {
  action(type="omfile" file="/var/log/portal-audit.log" fileCreateMode="0600")
  stop
}
CONF
rsyslogd -N1
systemctl restart rsyslog
cat > /etc/logrotate.d/portal-audit <<'CONF'
/var/log/portal-audit.log {
  su root root
  size 20M
  rotate 5
  missingok
  notifempty
  compress
  delaycompress
  create 0600 syslog adm
  postrotate
    /usr/bin/systemctl kill -s HUP rsyslog.service >/dev/null 2>&1 || true
  endscript
}
CONF
cat > /etc/systemd/system/portal-audit.service <<'CONF'
[Unit]
Description=Collect private portal access and security records
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/personal-ai-portal-security/collect-audit.py
ExecStartPost=/usr/sbin/logrotate --state /var/lib/personal-ai-portal-security/audit-logrotate.status /etc/logrotate.d/portal-audit
TimeoutStartSec=45
Nice=10
CONF
cat > /etc/systemd/system/portal-audit.timer <<'CONF'
[Unit]
Description=Update portal audit records every minute
[Timer]
OnBootSec=30
OnUnitActiveSec=60
[Install]
WantedBy=timers.target
CONF
cat > /etc/systemd/system/portal-geoip.service <<'CONF'
[Unit]
Description=Update attributed DB-IP Lite geolocation data
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/personal-ai-portal-security/update-geoip.py
TimeoutStartSec=600
Nice=15
CONF
cat > /etc/systemd/system/portal-geoip.timer <<'CONF'
[Unit]
Description=Check monthly IP geolocation database
[Timer]
OnCalendar=daily
Persistent=true
RandomizedDelaySec=900
[Install]
WantedBy=timers.target
CONF
python3 observatory_proxy.py
systemctl daemon-reload
systemctl enable --now portal-audit.timer portal-geoip.timer
systemctl start --no-block portal-geoip.service
