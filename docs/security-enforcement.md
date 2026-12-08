# Entry security and incident reviews

HAProxy 2.8 enforces `guard-v1` on the three audited HTTP frontends for the portal host only. Existing Cloudflare peer validation supplies the source IP. A client-supplied CF header from an untrusted peer never overrides it.

* Known sensitive paths (`.env`, `.git`, WordPress/PHP administration and traversal probes) receive 404 immediately. One path incident per IP per hour records these denials.
* Three such requests in 60 seconds trigger a web-access ban: 1 hour, then 24 hours, then 7 days for successive completed, unappealed bans in a rolling 30 days.
* At least 30 unknown-route 401/404 responses across 10 distinct path hashes in 60 seconds trigger a 60-second cooldown; recurrence within 24 hours triggers one hour. This only uses responses from the portal backend and excludes IPs with successful owner logins in the last seven days. Ordinary retries to a single endpoint do not qualify.
* Login bans retain the existing Fail2Ban six failures / ten minutes / one hour policy. Global login throttles and rejected write origins create separate alert incidents.
* Private/local IPs and Cloudflare's shared cross-zone Worker source are not automatically banned. Sensitive-path request rejection still applies.

Bans return 429 for web access. Exact existing VPN and subscription ACLs, `/v1`, device-agent paths, health/session, recovery endpoints and static assets remain outside web-IP bans. An Upgrade header alone is **not** an exemption. No firewall-wide ban, Cloudflare challenge, or API/VPN limit is installed. This is not a DDoS defense or a full application WAF.

The root-owned ten-second audit service evaluates fresh records and reconciles a durable HAProxy IP-to-expiry map using its admin socket. HAProxy checks the timestamp itself, so an expired entry cannot remain effective if the worker stops. Map changes are verified before acknowledging recovery. The portal never receives the host admin socket or Docker socket. Failure of the worker is visible in `syncedAt` and systemd; `parseErrors` exposes rejected log records. The bounded collector retains original behavior on partial records and rotated files. V2 logs use base64 for method/User-Agent, a SHA-256 path fingerprint, canonical attack categories and backend name; no query/body/cookie/key/full sensitive URI is recorded. Unknown-host rejected requests are retained with an anonymous `unknown-host-*` category, without expanding IP-ban scope. Invalid methods become `OTHER`, not silently normalized to `GET`.

## Notifications and recovery

The existing private SMTP configuration remains in `/etc/personal-ai-portal/alerts.env`. Every new incident is queued in portal SQLite; the one-minute mail timer sends up to 30 pending incidents per digest. Repeated requests within the same active incident do not send more email. Failed SMTP delivery retains pending incidents; SMTP acceptance is not a guarantee of inbox delivery. Rare acknowledgement failures can cause duplicate delivery. Existing listening-completion mail is unchanged.

Messages include policy, scope, trigger/expiry/evidence times, IP, approximate DB-IP city/country, threshold, observed counts, attack category, method/status/backend and sanitized self-reported User-Agent. Geo lookup failure is displayed as unknown. Sensitive-path-only events and alerts explicitly explain that there is no whole-IP ban to lift.

Links carry a random 256-bit token in the fragment, stored only as a digest in SQLite. They expire after seven days and bind to an incident, not an IP. Opening/previewing/inspecting does not change state. An explicit same-origin JSON POST registers a false positive and requests release of that incident. Later incidents for the same IP remain effective. Expired incidents can still be marked as false positives. Old login-only recovery links remain supported and record their review outcome. Login recovery also clears the Fail2Ban jail state so subsequent attacks can trigger a new ban. After installation, Fail2Ban expiry uses the SQLite timestamp; its `actionunban` is a no-op to prevent stale actions deleting a later ban. For host-side manual recovery use the portal recovery flow, or both `fail2ban-client set portal-login unbanip IP` and `docker exec personal-ai-portal /usr/local/bin/portal security-unban IP` when intentionally clearing that IP.

The authenticated security page provides the same review flow, with an additional administrative-release option that is not counted as a false positive. Review requests are idempotent; evidence is retained.

## Reporting definitions

* **Blocked requests:** actual edge `probe-deny`/`ip-deny`, all edge login 429 responses, and app origin-rejected events. App login-blocked/global-throttle logs remain incident evidence but are not counted again. In particular, one global-throttle log marks an episode, while every actual rejected request is counted from the edge. Direct host-internal login requests that bypass HAProxy are outside the edge-request count.
* **Ban incidents:** web or login bans, including the short web cooldown.
* **Policy incidents:** path denials, bans and alert episodes. These are not the same denominator as requests.
* **False positives:** incidents explicitly marked by email confirmation or the owner; ordinary administrative releases are separate.
* **Unappealed:** no owner action; by the owner's requested convention treated as not a false positive, **not independently verified malicious traffic**.

Daily counters use Asia/Singapore calendar dates and survive the 30-day raw-audit retention. Incidents and review outcomes persist. The security page offers 7/30/90/365-day views and a JSON export with all pages of incident evidence. Statistics begin at guard activation, not by retrospectively labelling old scans as new attacks. Reports do not include requests Cloudflare rejected before they reached the origin. No scheduled weekly email is installed by this change.

## Release and rollback

Use a reviewed PR and all passing CI, including real HAProxy routing and Chromium/WebKit recovery tests. Deploy the portal with **both** Compose files, preserving the read-only Obsidian vault. Then run `sudo bash deploy/security/install-guard.sh` from the deployed source. The rotation fragment specifies its user explicitly because direct logrotate invocation does not inherit Ubuntu's global configuration. Policy synchronization runs before rotation; maintenance failures remain visible without preventing a policy sync. Back up `/etc/logrotate.d/portal-audit`, the existing HAProxy configuration, `/opt/personal-ai-portal-security`, Fail2Ban actions and systemd units first. Never copy SMTP secrets into a repository or release bundle.

Rollback restores those host files and the previous image/source, validates and reloads HAProxy, reloads systemd/Fail2Ban and restarts the audit timer. Keep the SQLite evidence and counters; do not restore an older database over ongoing notes, boards, quotas or sessions. Additive guard tables are safe for the previous application to ignore. Persistent bans can be removed using the authenticated review action or host-side incident recovery; avoid deleting the incident ledger to clear a ban.
