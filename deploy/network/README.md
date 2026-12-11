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

## IPv4-first routes and tunnel ingress

The default `/clash/<token>` and `/sub/<token>` profiles now contain six IPv4
entrances to the same Singapore VPS: direct VLESS/SS-WebSocket, Cloudflare CDN
VLESS/SS-WebSocket, and Cloudflare Tunnel VLESS/SS-WebSocket. These are alternative
paths/protocols, not six independent servers. Direct connections keep the valid
`sg.996cjz.com` TLS SNI and WebSocket Host while dialing the origin IPv4; TLS
verification remains enabled. Append `?ipv6=1` to either subscription URL to also
include the three original IPv6 entrances. Tokens and node credentials do not change.

Clash's `PROXY` selection offers `AUTO` first. AUTO tests for HTTP 204 every 300
seconds with a 15-second deadline and 75 ms switch tolerance. It selects by latency,
not download throughput, and never falls back to DIRECT. Existing clients may retain
their previous manual selection after updating; select AUTO or Direct-VLESS explicitly.
The universal SS/VLESS URI list cannot encode Clash proxy groups.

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
