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
