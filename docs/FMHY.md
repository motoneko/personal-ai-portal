# FMHY in 栖站

`/fmhy/` is a private portal module, using the existing Animal Island shell,
navigation and system/dark theme. It is independent of the official FMHY site.
The homepage's four primary entries remain agy, Codex, translation and notes.

## Content and attribution

[fmhy/FMHY](https://github.com/fmhy/FMHY) is the category entry point.
The [official self-hosting guide](https://fmhy.net/other/selfhosting) points to
[fmhy/edit](https://github.com/fmhy/edit) as the maintained directory source.
This integration fetches 23 main category Markdown files from that repository,
pinned to a single commit per refresh. Index, news, feedback, site code and the
unsafe-site warning list are not indexed as resource recommendations.
Source links, revision, timestamp, original descriptions and community stars
remain visible. Mirrors and supplemental links are expandable.

The portal's MIT license covers its integration code. Upstream directory content
is fetched at runtime, not vendored or relicensed under the portal's MIT license;
the upstream repository does not declare a blanket code/content license in its
GitHub license metadata. Refer to the upstream project and self-hosting guidance
for its content and attribution. This is not an official FMHY service.

## Runtime and limits

For existing HAProxy installations, run `sudo python3 deploy/security/fmhy_route.py`
after deploying the new portal image. It validates and gracefully reloads HAProxy,
adds only the two FMHY route tokens, and keeps a private configuration backup.

No new container or credentials. SQLite in the existing portal data volume stores
the last successful catalog and favorites (shared by the island owner's devices).
First authenticated visit starts background synchronization. Visits refresh a
snapshot older than 24 hours. Manual refresh is available with a five-minute
cooldown; the browser polls during synchronization. A failed refresh preserves
all previous data and favorites. The first sync can take several minutes.

Only fixed GitHub endpoints and allowlisted filenames are fetched; redirects are
rejected. Requests have timeouts, each source is capped at 1 MiB, the entire job at
four minutes, and the index at 40,000 entries. No upstream scripts or raw HTML
execute. Resource links allow HTTP(S) only and open with noopener/noreferrer.
No previews, favicons or tracking requests are sent to listed sites while browsing.

Search is server-side, case-insensitive AND matching across title, description,
URL and section. Categories, subtopics, community stars and favorites can combine.
Pages contain at most 36 entries. Nothing is downloaded from FMHY on the homepage.
Anonymous access cannot discover this module; writes require the portal session
and same-origin JSON request. Favorites are stored separately from catalog updates.

Tests: Go parser/cache/auth/filter tests and `node tests/fmhy.mjs` (Chromium and
WebKit). Browser tests use deterministic fixtures, not external FMHY availability.
