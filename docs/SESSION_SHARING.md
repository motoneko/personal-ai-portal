# agy guest gateway

The remote relay provides password-protected links for one agy session at
`/agy/s/<share-id>/#<secret>`. The portal's `agyShareProxy` runs before the normal
anonymous gate and only forwards an explicit set of guest paths. It strips
owner credentials and signs with a dedicated non-owner gateway identity. The
relay checks the share password and issues its own path-scoped guest cookie;
a portal session is never created. Visitor responses are no-store/no-referrer.

Deploy the matching qizhan-codex-remote sharing release first, then this portal
release using all production compose overlays. Preserve the remote state volume,
portal database, gateway key and Obsidian/Claude/rooms mounts.

After both containers are healthy, run:

```sh
sudo python3 deploy/security/agy_share_route.py
```

The script adds `/agy` and `/agy/` to existing portal route ACLs, preserves other
routes, saves a backup, validates HAProxy and reloads it. It is idempotent. Rollback
restores the HAProxy backup and previous portal/relay images; never replace the
live state volume with an old copy after new visitor activity.

Portal tests verify anonymous route matching, owner-credential stripping,
gateway signing, origin checks, cache policy, and private-route isolation. The
relay repository has the password/authorization and real-browser workflow tests.
