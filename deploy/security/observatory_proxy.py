#!/usr/bin/env python3
"""Add sanitized request metadata to the existing HTTP frontends; no raw URI logging."""

import re
from pathlib import Path
import subprocess

PAGES = [
    "/",
    "/notes/",
    "/chat/",
    "/quant/",
    "/codex/",
    "/draw/",
    "/tools/",
    "/status/",
    "/quota/",
    "/security/",
    "/ios/",
    "/portal-login/",
    "/dashboard",
    "/admin/dashboard",
    "/login",
]


def patch(source):
    if "# portal observatory v1" in source:
        return source
    # Preserve existing portal ACLs and routes; add this page only.
    lines = source.splitlines(keepends=True)
    for i, line in enumerate(lines):
        fields = line.split()
        if fields[:3] == ["acl", "portal_path", "path"]:
            lines[i] = line.rstrip() + " /security\n"
        if fields[:3] == ["acl", "portal_path", "path_beg"]:
            lines[i] = line.rstrip() + " /security/\n"
    blocks = re.split(
        r"(?=^(?:frontend|backend|listen|defaults|global) )", "".join(lines), flags=re.M
    )
    changed = 0
    for i, b in enumerate(blocks):
        if not b.startswith("frontend ") or not re.search(
            r"^\s+mode http\s*$", b, re.M
        ):
            continue
        if "log-format " in b:
            raise ValueError("Existing custom log format requires review")
        additions = """    # portal observatory v1
    acl audit_cf src -f /etc/haproxy/portal-cloudflare.lst
    http-request set-var(txn.audit_site) str(0)
    http-request set-var(txn.audit_site) str(1) if { hdr(host),lower,field(1,:) -m str sg.996cjz.com }
    http-request set-var(txn.audit_ip) src
    http-request set-var(txn.audit_ip) req.hdr_ip(CF-Connecting-IP) if audit_cf { req.hdr_ip(CF-Connecting-IP) -m found }
    http-request set-var(txn.audit_route) str(other)
    http-request set-var(txn.audit_kind) str(request)
"""
        for page in PAGES:
            paths = (
                page
                if page == "/" or not page.endswith("/")
                else page + " " + page[:-1]
            )
            additions += f"    http-request set-var(txn.audit_route) str({page}) if {{ path -i {paths} }}\n"
            additions += f"    http-request set-var(txn.audit_kind) str(visit) if {{ path -i {paths} }} {{ method GET HEAD }}\n"
        additions += """    http-request set-var(txn.audit_kind) str(probe) if { path,url_dec,lower -m reg (^|/)([.]env|[.]git|wp-admin|wp-login[.]php|xmlrpc[.]php|phpmyadmin)(/|[.]|$) }
    http-request set-var(txn.audit_kind) str(probe) if { path,url_dec -m sub ../ }
    http-request set-var(txn.audit_route) str(sensitive-path-probe) if { var(txn.audit_kind) -m str probe }
    http-request set-var(txn.audit_route) str(portal-login-api) if { path -i /portal-api/login }
    log-format "portal_audit site=%[var(txn.audit_site)] at=%Ts ip=%[var(txn.audit_ip)] kind=%[var(txn.audit_kind)] route=%[var(txn.audit_route)] status=%ST method=%HM"
"""
        # Request rules must precede existing redirects / backend selection rules.
        b = b.replace("    option httplog\n", "")
        b = re.sub(
            r"(^\s+mode http\s*\n)", lambda m: m[0] + additions, b, count=1, flags=re.M
        )
        blocks[i] = b
        changed += 1
    if changed != 3:
        raise ValueError("Unexpected HTTP frontend topology")
    return "".join(blocks)


if __name__ == "__main__":
    p = Path("/etc/haproxy/haproxy.cfg")
    old = p.read_text()
    new = patch(old)
    if old == new:
        print("Audit routing already configured")
        raise SystemExit
    backup = p.with_name("haproxy.cfg.before-observatory")
    if backup.exists():
        raise SystemExit("Backup exists; inspect before changing")
    backup.write_text(old)
    backup.chmod(0o600)
    try:
        p.write_text(new)
        subprocess.run(["haproxy", "-c", "-f", str(p)], check=True)
        subprocess.run(["systemctl", "reload", "haproxy"], check=True)
    except Exception:
        p.write_text(old)
        subprocess.run(["systemctl", "reload", "haproxy"], check=False)
        raise
