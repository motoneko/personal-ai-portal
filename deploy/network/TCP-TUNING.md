# Measured TCP tuning (opt-in)

These files are not installed by Compose or by the subscription exporter. Apply
only after the PR's browser, application and container CI all succeed, and keep
the change only if an actual WAN trial improves performance without regressions.

## Evidence and limits

The December 2026 investigation found a large route-dependent difference using
the same download source: the VPS fetched 20 MB at 54.6 MB/s, while successful
client downloads through direct VLESS/SS were 4.6–5.4 MB/s and CDN VLESS was
0.8 MB/s. A second direct VLESS attempt and a Tunnel attempt failed to connect;
successful throughput samples alone do not establish route reliability.

During the baseline, ENA bandwidth allowance counters did not increase. The PPS
allowance counter increased by 82, so packet-rate bursts remain a possible
contributor, not proof of a sustained bandwidth cap. Proxy processes did not
saturate a CPU core. Direct TCP RTT rose from about 80 ms to 140–220 ms under
load, with advertised receive windows larger than the congestion window.
The bottleneck is on the client delivery path in this sample; neither the exact
carrier hop nor the Wi-Fi contribution can be identified from these measurements.

Do not enlarge socket buffers, replace the multiqueue qdisc, upgrade the instance,
or promise line-rate throughput on this evidence alone. Compare complete and
failed requests, TTFB, RTT, retransmissions, CPU and ENA counter **deltas**. Use
monotonic clocks for parallel throughput and count application bytes, not a
sum of inbound and outbound interface traffic. Latency-based AUTO selection is
not a throughput benchmark.

## Reversible trial

1. Save `sysctl -n net.ipv4.tcp_congestion_control` in a root-only release record.
   Back up any existing `/etc/sysctl.d/90-portal-tcp.conf` and
   `/etc/modules-load.d/portal-tcp.conf`, including whether they were absent.
   Do not overwrite an unrelated configuration. Check other sysctl files for
   conflicting congestion-control settings before persisting.
2. Confirm the running kernel supports BBR, then `sudo modprobe tcp_bbr` and check
   `sysctl net.ipv4.tcp_available_congestion_control` includes `bbr`. On the audited
   6.17 AWS kernel, TCP internal pacing permits retaining the existing mq/fq_codel
   setup. Do not apply this assumption to an unsupported kernel.
3. Run `sudo sysctl -w net.ipv4.tcp_congestion_control=bbr`. This changes the
   default for newly initialized sockets; it does not convert established TCP
   connections. Start fresh diagnostic client connections and verify the actual
   public-port 443 data sockets report `bbr` in `sudo ss -tin`. Do not infer the
   data-path algorithm merely from the global sysctl. If new accepted sockets
   retain the old algorithm, validate HAProxy config and gracefully reload only
   HAProxy, wait for readiness, and verify again. Do not restart proxy backends,
   the portal, Codex sessions or Obsidian Sync.
4. Repeat bounded sequential downloads through the same direct and CDN paths,
   with the same source, sizes and client. Compare repeated samples with CUBIC,
   including a return-to-CUBIC control when time-of-day variation is material.
   Preserve TLS verification. Never log private subscriptions or credentials.
5. On a failed probe, degraded reliability, or no repeatable improvement, restore
   the saved runtime algorithm with `sysctl -w`, verify fresh sockets again and
   leave the persistent configuration untouched. Module presence alone does not
   enable BBR. A graceful listener reload may be needed as in step 3.

## Persistence and rollback

After a successful trial, install `portal-tcp.modules` as
`/etc/modules-load.d/portal-tcp.conf` and `90-portal-tcp.conf` as
`/etc/sysctl.d/90-portal-tcp.conf` (root:root, mode 0644). Apply only this file with
`sudo sysctl -p /etc/sysctl.d/90-portal-tcp.conf`; do not reload unrelated sysctls.
Verify runtime settings, new data sockets and existing website/API routes. No
reboot is necessary. Record results separately from the baseline above.

To roll back, restore the two prior files (or remove only the files created by
this release if originally absent), restore the saved runtime algorithm, and
verify new data sockets. Leave the BBR module loaded if any live socket uses it;
unloading it is unnecessary. No application data or volume is modified.
