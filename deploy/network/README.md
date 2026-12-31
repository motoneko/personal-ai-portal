# Private subscription exporter

Versioned copy of the existing loopback-only subscription service. Runtime secrets
remain in `/etc/x-ui/vpn-deployment.json` and `/etc/shadowsocks-libev/config.json`;
never put subscription tokens, passwords or exported profiles in this repository.
The service continues serving the same `/sub/<token>`, `/clash/<token>` and ACME
challenge routes through the existing reverse proxy.

The universal SS URI export must retain `mux=0` when the source plugin options
contain `mux: false`. Omitting it changes the v2ray-plugin client's default and
caused requests through the existing WebSocket transport to time out. The same
IPv6 TLS endpoint successfully forwarded Google requests when `mux=0` was explicit.
This fixes export consistency without changing node names, ports or credentials.
The tests round-trip all three SS-WebSocket nodes from Clash to universal URIs.

After successful PR CI, back up `/usr/local/sbin/private-subscription-server`,
install `subscription_server.py` there with mode 0755 and restart only its systemd
unit. Verify both public subscription formats without logging their contents,
then test the exported nodes with real proxy clients. Roll back by restoring the
backup and restarting that same unit. Portal, HAProxy, Xray and SS do not need a
restart. Shadowrocket must refresh its subscription and reconnect to load changes.

SS-WebSocket profiles declare UDP unsupported. Universal SIP002 clients may not
preserve that flag; this change does not invent a client-specific UDP URI option.
Use a supported transport/client setting for UDP rather than assuming WS carries it.

## One subscription with separate IPv4 and IPv6 groups

The default `/clash/<token>` and `/sub/<token>` profiles contain both address
families: six legacy IPv4 entrances and three IPv6 entrances. With the extra
protocols enabled, this becomes eleven IPv4 and three IPv6 nodes. These are
alternative paths/protocols to one Singapore VPS, not independent servers.
Direct connections keep the valid
`sg.996cjz.com` TLS SNI and WebSocket Host while dialing the origin IPv4; TLS
verification remains enabled. No query parameter is needed. `?ipv6=1` remains
compatible; `?ipv6=0` optionally exports IPv4 only. Tokens and node credentials
do not change. IPv6 nodes have explicit `-IPv6` labels and follow all IPv4 nodes
in both formats. Refresh the existing subscription to see the new layout.

AUTO is the first group in the exported display order and the first choice in PROXY.
Clash's group layout is:

| Group | Contents |
| --- | --- |
| PROXY | AUTO (default, pinned first), IPv4, IPv6, DIRECT |
| IPv4 | AUTO (default), FALLBACK, IPv4 · 直连, IPv4 · CDN / Backbone |
| AUTO | Latency selection among direct IPv4 nodes only |
| FALLBACK | Ordered failover among direct IPv4 nodes only |
| IPv4 · 直连 | Manual direct IPv4 selection (up to five protocols) |
| IPv4 · CDN / Backbone | Manual CDN and Tunnel IPv4 selection |
| IPv6 | Direct nodes, plus a separate relay group on dual-stack deployments |

AUTO and FALLBACK retain their names so an existing `GLOBAL → AUTO` selection
continues to work. IPv6 is never mixed into the IPv4 groups. AUTO tests for HTTP 204 every
60 seconds with an 8-second deadline and 75 ms switch tolerance. It selects by latency,
not download throughput. `FALLBACK` uses the same direct nodes in subscription order,
choosing the first healthy entry rather than the lowest latency. Neither group falls
back to DIRECT or CDN. Health checks do not guarantee bandwidth, and switching cannot
move an existing TCP connection to another node; reconnect affected applications.
In global mode select `GLOBAL → PROXY` to navigate the family groups, or keep
`GLOBAL → AUTO` for automatic IPv4 selection; changing PROXY alone does not change
GLOBAL's selection. In rule mode use `PROXY → AUTO`. To use IPv6, select
`PROXY → IPv6` (and `GLOBAL → PROXY` in global mode). This requires working IPv6
connectivity on the client network. Existing clients may retain manual selections;
previous IPv6 entries were renamed to identify their address family explicitly.
The universal URI list cannot encode Clash groups; clients such as Shadowrocket
receive the same clearly labeled, ordered nodes but control their own grouping UI.

## Optional dual-stack failover

When the existing IPv6 listeners have been tested, the operator can enable
`VPN_DUAL_STACK=1` in the exporter service and install `qizhan-auto.conf` as
`/etc/qizhan/qizhan-auto.conf` (root-owned, mode 0644). Restart only the
subscription service. Disable the option to restore the previous export.
`?ipv6=0` always produces the original IPv4-only subscription.

With all extra protocols enabled the original 14 entries retain their names and
order. Three additional IPv6 direct entries reuse the verified VMess, AnyTLS
and Hysteria2 listeners. Six IPv6 relay entries use the two original proxied
hostnames for SNI and WebSocket Host. They dial IPv6 literals so the universal
URI list can request a specific family too. The exporter periodically reads
AAAA records from the system resolver, accepts only addresses in the configured
Cloudflare prefix and distributes the two hosts across different answers where
available. The last successful answers expire after one hour without a refresh.
Missing or expired answers omit the affected new relay entries. Refresh the
subscription to pick up address changes. A client needs working IPv6 connectivity
to use IPv6 nodes.

- **FlClash** — refresh the original subscription. In rule mode choose
  `PROXY → 双栈容灾`. In global mode select that group in GLOBAL. The existing
  `AUTO` and `FALLBACK` still use direct IPv4 nodes only.
- **Shadowrocket** — refresh the original node subscription and optionally import
  the separate policy from `/clash/qizhan-auto.conf` in the configuration tab.
  Enable it and select configuration routing. It applies a new rule set for
  non-local traffic. Keep a copy of any custom rules or integrate just the
  proxy group into an existing configuration. This public policy contains no
  server addresses or credentials, and matches the original node labels.
- Both policies limit automatic choices to UDP-capable nodes, preferring direct
  IPv4, direct IPv6 and then IPv6 relays in subscription order. The impaired
  IPv4 relays remain manually selectable. Neither policy adds an unproxied
  fallback for internet traffic. A short availability check cannot measure
  sustained throughput, and switching applies to new connections. Verify the
  full response body from the client network before relying on a route.

## Tunnel routing

`configure_tunnel.py` repairs the conflict between cloudflared's plain HTTP and
the internal mux's required PROXY v2 preamble. It moves only the existing PROXY
HTTP listener/mux target from loopback port 9080 to 9081, preserving the frontend's
routes and real-IP checks. A separate loopback-only 9080 frontend accepts the
Tunnel hostname and the two existing WebSocket paths, rejecting all other routes.
The remote-managed Tunnel can continue targeting `http://127.0.0.1:9080` unchanged.
Do not remove `accept-proxy` from the shared private HTTP frontend to work around this.

After all PR checks succeed:

1. Back up HAProxy config, subscription executable, and the matching source copies.
2. Run `python3 configure_tunnel.py --check` to validate the staged config with the
   production HAProxy, then run without `--check` for a graceful reload. The script
   rejects unexpected topology and restores the backup if validation/reload fails.
3. Deploy the subscription executable and restart only the subscription service.
4. Verify plain Tunnel and PROXY-prefixed handshakes, both public subscription
   formats, real client requests through all six default nodes, portal login/API
   routing, and unchanged container instances. Preserve the optional IPv6 profile.
5. On regression, restore HAProxy/source/exporter backups, validate/reload HAProxy,
   and restart the subscription service. No portal, Xray, SS or cloudflared restart
   is required.

`Dockerfile.test` runs a real HAProxy 2.8 integration test with isolated loopback
sockets, both WebSocket backends, duplex payloads, PROXY source-IP preservation,
and rejection of private portal/API paths and forged forwarding headers.

## Moving to another VPS

Set `VPN_PUBLIC_IPV4`, `VPN_PUBLIC_IPV6`, and optionally `VPN_IPV6_PORT` in the
subscription service environment (for example through a systemd drop-in with
`EnvironmentFile=/etc/default/private-subscription-server`). Existing deployments
retain their default addresses when no override is set. Address overrides are
validated; TLS SNI and WebSocket Host remain `sg.996cjz.com`, including optional
IPv6 routes, so the domain certificate remains valid after an IP change.

Keep the deployment subscription ID and node credentials unchanged. Also update
HAProxy bind addresses and any host-specific firewall rules before starting the
new origin. A snapshot does not transfer live process/terminal state. Keep cloned
Tunnel connectors, sync workers and scheduled mail jobs stopped while staging.
Verify data consistency and decide the final write cutover before changing DNS.
Clients must refresh subscriptions to receive the new direct IP; DNS changes alone
do not update literal IP addresses stored in existing client profiles.
# Optional VMess, AnyTLS and Hysteria2 nodes

`subscription_server.py` accepts an optional `extra_protocols` object in the
private `/etc/x-ui/vpn-deployment.json` file. Existing deployments without it
retain their original profiles. Provision the listeners before adding this
metadata; never commit the real credentials or subscription identifier.

```json
{
  "extra_protocols": {
    "vmess": {"uuid": "f47ac10b-58cc-4372-a567-0e02b2c3d479", "path": "/replace-with-random-path"},
    "anytls": {"password": "replace-with-independent-random-secret", "port": 8443},
    "hysteria2": {"password": "replace-with-another-random-secret", "port": 8443}
  }
}
```

Generate independent secrets and a new UUID on the server. `enabled: false`
omits a provisioned protocol from exports. Both the universal `/sub/` format
and Clash YAML `/clash/` format include the new nodes. Only direct IPv4 nodes
join AUTO/FALLBACK; CDN and Tunnel variants remain in their manual group.
VMess uses AEAD (`alterId: 0`) and WebSocket/TLS, with direct, CDN and existing
Tunnel routes. AnyTLS and Hysteria2 connect to `VPN_PUBLIC_IPV4` with the
existing domain as SNI and certificate verification enabled; ordinary
Cloudflare orange-cloud HTTP proxying cannot carry them directly.

Runtime: official sing-box **1.14.9**, Linux amd64 archive SHA-256
`24cadd90f6907ea0c5786a7dd61a3bfc1aa6b6fd0c4455fcf8737b57f6018f33`.
Verify the archive against the official release before installation. Install
its binary at `/usr/local/lib/qizhan-extra-proxies/sing-box`.
`extra_protocols.server_config(deployment, certificate_path)` builds its
configuration; `haproxy_config(current, deployment)` adds only the three
existing HTTP/WebSocket entry-point routes and one loopback backend. It
rejects unknown frontend layouts or an already-installed route rather than
silently rewriting unrelated routing.

Use `/etc/qizhan-extra-proxies/config.json` (root-only mode 600), with the TLS
path `/run/credentials/qizhan-extra-proxies.service/tls.pem`. Install the three
`qizhan-extra-proxies*` systemd units from this directory. The unprivileged
service receives the config and existing combined PEM through systemd
credentials; the path unit restarts only this service after PEM replacement.
The PEM must include the domain's full certificate chain and private key.

Ports: VMess listens only on `127.0.0.1:10081` behind existing HTTPS 443;
AnyTLS uses **TCP 8443** and Hysteria2 uses **UDP 8443**. Allow those two public
ports in the instance firewall, never the loopback backend. The original
Shadowsocks UDP 443, website, VLESS, and Tunnel listeners stay in place.
New protocols reject private/loopback/link-local destinations after DNS
resolution. Hysteria2 has no configured bandwidth cap and uses its default
adaptive congestion control.

Before deployment, back up HAProxy, subscription executable and private
deployment metadata; run Python network tests, the Go YAML round-trip tests,
`sing-box check`, and `haproxy -c` against staged files. Start/verify the new
service and reload HAProxy, then test real authenticated forwarding before
publishing metadata and restarting the subscription generator. Rollback
restores those three backed-up files and disables the new service/path unit;
it does not recreate application containers or change any persistent volumes.

Clients need protocol support: use a current Shadowrocket or Mihomo-based
client (such as FlClash), then refresh the existing subscription. An old
client may reject AnyTLS even when the server is healthy.

The shared sing-box unit sets MemoryHigh to 256 MiB and MemoryMax to 384 MiB.
Check both effective cgroup values and host MemAvailable after a systemd daemon
reload. The [link monitor](../vpn/README.md) records high and sock_throttled
increments separately from the network interface's packet and bandwidth limits.
