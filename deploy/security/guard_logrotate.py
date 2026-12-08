#!/usr/bin/env python3
"""Preserve the explicit rotation identity when invoked without logrotate.conf."""
from pathlib import Path
import re


def patch(source, log_path='/var/log/portal-audit.log'):
    marker = log_path + ' {\n'
    if source.count(marker) != 1 or source.count('}') != 1:
        raise ValueError('Unexpected audit rotation configuration')
    if re.search(r'^\s*su\s+', source, re.M):
        return source
    # This root-owned configuration creates a syslog:adm log and signals rsyslog.
    # Direct invocation skips Ubuntu's global su directive; /var/log is 0775
    # root:syslog. Explicit root ownership is required for the configured create.
    return source.replace(marker, marker + '  su root root\n', 1)


if __name__ == '__main__':
    path = Path('/etc/logrotate.d/portal-audit')
    source = path.read_text()
    updated = patch(source)
    if updated != source:
        path.write_text(updated)
