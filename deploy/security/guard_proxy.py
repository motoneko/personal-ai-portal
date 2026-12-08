#!/usr/bin/env python3
"""Scoped HAProxy enforcement. No URI, query, cookie or credential logging."""
import re
MAP = '/etc/haproxy/portal-guard.map'

def patch(source):
    if '# portal guard v1' in source:
        return source
    blocks = re.split(r'(?=^(?:frontend|backend|listen|defaults|global) )', source, flags=re.M)
    changed = 0
    for i, block in enumerate(blocks):
        if '# portal observatory v1' not in block:
            continue
        if 'log-format "portal_audit ' not in block:
            raise ValueError('Missing audit format')
        # Copy exact transport ACLs before new rules, never infer an exemption from Upgrade alone.
        exemptions = []
        for line in block.splitlines():
            fields = line.split()
            if len(fields)>3 and fields[0]=='acl' and fields[1] in ('acme_path','clash_path','private_subscription_path','xui_subscription_path','vless_path','ss_ws_path'):
                exemptions.append('    acl guard_exempt ' + ' '.join(fields[2:]))
        additions = '\n'.join(exemptions) + '''
    # portal guard v1
    acl guard_site var(txn.audit_site) -m str 1
    acl guard_exempt path /v1 /portal-api/health /portal-api/session /portal-api/recovery/inspect /portal-api/recovery/redeem
    acl guard_exempt path_beg /v1/ /codex/agent/ /portal-login/recover/ /portal-assets/ /portal-api/guard-recovery/
    http-request set-var(txn.guard_action) str(none)
    http-request set-var(txn.guard_hash) str(-)
    http-request set-var(txn.guard_agent) str(-)
    http-request set-var(txn.guard_now) date
    http-request set-var(txn.guard_until) var(txn.audit_ip),map_ip_int(/etc/haproxy/portal-guard.map,0)
    http-request set-var(txn.guard_hash) path,sha2(256),hex if guard_site !guard_exempt
    http-request set-var(txn.guard_agent) req.hdr(user-agent),bytes(0,160),base64 if guard_site !guard_exempt { req.hdr(user-agent) -m found }
    http-request set-var(txn.audit_route) str(env-file) if { path,url_dec,lower -m reg (^|/)[.]env(/|[.]|$) }
    http-request set-var(txn.audit_route) str(git-metadata) if { path,url_dec,lower -m reg (^|/)[.]git(/|$) }
    http-request set-var(txn.audit_route) str(wordpress-scan) if { path,url_dec,lower -m reg (^|/)(wp-admin|wp-login[.]php|xmlrpc[.]php)(/|$) }
    http-request set-var(txn.audit_route) str(database-admin-scan) if { path,url_dec,lower -m sub phpmyadmin }
    http-request set-var(txn.audit_route) str(path-traversal) if { path,url_dec -m sub ../ }
    http-request set-var(txn.guard_action) str(probe-deny) if guard_site !guard_exempt { var(txn.audit_kind) -m str probe }
    http-request deny deny_status 404 if { var(txn.guard_action) -m str probe-deny }
    http-request set-var(txn.guard_action) str(ip-deny) if guard_site !guard_exempt { var(txn.guard_until),sub(txn.guard_now) -m int gt 0 }
    http-request deny deny_status 429 if { var(txn.guard_action) -m str ip-deny }
'''
        log = '    log-format "portal_audit site=%[var(txn.audit_site)] at=%Ts ip=%[var(txn.audit_ip)] kind=%[var(txn.audit_kind)] route=%[var(txn.audit_route)] status=%ST method=%[method,base64] guard=%[var(txn.guard_action)] hash=%[var(txn.guard_hash)] backend=%b agent=%[var(txn.guard_agent)] end=1"\n'
        block = re.sub(r'^\s*log-format "portal_audit [^\n]*\n', lambda _: additions + log, block, count=1, flags=re.M)
        blocks[i] = block
        changed += 1
    if changed != 3:
        raise ValueError('Expected exactly three audited HTTP frontends')
    return ''.join(blocks)
