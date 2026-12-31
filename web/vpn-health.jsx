import React, { useState, useEffect } from "react";
import { Button } from "animal-island-ui";
import "./vpn-health.css";

const spans = {
  "1h": ["1 小时", 60],
  "24h": ["24 小时", 96],
  "7d": ["7 天", 84],
  "30d": ["30 天", 120],
};
const transports = {
  tls443: "TCP 443",
  tls8443: "TCP 8443",
  quic8443: "UDP 8443",
};
const nodes = {
  vless: "VLESS",
  ss: "Shadowsocks",
  vmess: "VMess",
  anytls: "AnyTLS",
  hysteria2: "Hysteria2",
};
const clock = (t, date = false) =>
  t
    ? new Date(t * 1000).toLocaleString("zh-CN", {
        month: date ? "2-digit" : undefined,
        day: date ? "2-digit" : undefined,
        hour: "2-digit",
        minute: "2-digit",
        second: date ? undefined : "2-digit",
        hour12: false,
      })
    : "尚无记录";
const fmt = (v) => (v == null ? "—" : v.toLocaleString("zh-CN"));
const sum = (bins, k) => {
  const vals = bins.map((b) => b.metrics[k]).filter(Number.isFinite);
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
};
function stats(bins, k) {
  let hit = 0,
    n = 0,
    ms = 0;
  for (const b of bins) {
    const entry = b.checks[k];
    if (!entry) continue;
    hit += entry[0];
    n += entry[1];
    ms += entry[2];
  }
  return { hit, n, ms };
}
const trouble = (b) => Object.values(b.checks).some(([h, n]) => h < n);
const slowMs = 2000;
const labels = { ...transports, ...nodes };
function slowChecks(bin) {
  return Object.entries(bin.checks).flatMap(([key, [hit, , total]]) => {
    // Before peak tracking, single-success bins still have an exact duration.
    const ms = bin.peaks?.[key] ?? (hit === 1 ? total : 0);
    if (!hit || ms < slowMs) return [];
    const [source, id] = key.split("_");
    return [
      (source === "host" ? "VPS " : "电脑 ") + labels[id] + " " + ms + " ms",
    ];
  });
}
const limits = [
  "pps",
  "rx",
  "tx",
  "ct",
  "high",
  "throttle",
  "rxError",
  "listenDrop",
];
const warned = (b) => limits.some((k) => b.metrics[k] > 0);
function Rate({ bins, id }) {
  const { hit, n, ms } = stats(bins, id);
  if (!n) return <span className="lh-empty">未采样</span>;
  return (
    <span className={hit === n ? "" : "lh-warn"}>
      <b>{((hit / n) * 100).toFixed(hit === n ? 0 : 1)}%</b>
      <small>
        {hit}/{n}
        {hit > 0 ? " · " + Math.round(ms / hit) + " ms" : ""}
      </small>
    </span>
  );
}
function Details({ bin }) {
  const m = bin.metrics;
  const slow = slowChecks(bin);
  const failures = Object.entries(labels).flatMap(([key, name]) =>
    ["client", "host"].flatMap((source) => {
      const value = bin.checks[source + "_" + key];
      return value && value[1] > value[0]
        ? [
            (source === "host" ? "VPS " : "电脑 ") +
              name +
              " " +
              (value[1] - value[0]) +
              "/" +
              value[1],
          ]
        : [];
    }),
  );
  return (
    <div className="lh-point" aria-live="polite">
      <b>{clock(bin.at, true)}</b>
      <span>
        PPS 超限 {fmt(m.pps)} · 入 / 出超限 {fmt(m.rx)} / {fmt(m.tx)} ·
        连接跟踪超限 {fmt(m.ct)} · TCP 重传 {fmt(m.retrans)}
      </span>
      <span>
        CPU 峰值 {fmt(m.cpu)}% · 可用内存最低 {fmt(m.available)} MiB · sing-box
        峰值 {fmt(m.memory)} MiB
      </span>
      <span>
        内存回收 {fmt(m.high)} · 套接字节流 {fmt(m.throttle)} · UDP 接收错误{" "}
        {fmt(m.rxError)} · 监听队列丢弃 {fmt(m.listenDrop)}
      </span>
      {slow.length > 0 && (
        <b className="lh-slow">慢响应峰值　{slow.join("，")}</b>
      )}
      {failures.length > 0 ? (
        <b className="lh-warn">探测失败　{failures.join("，")}</b>
      ) : (
        <span>
          {Object.keys(bin.checks).length
            ? "已执行的探测均成功"
            : "时段内没有握手或网页探测"}
        </span>
      )}
    </div>
  );
}

function LinkChart({ data, range }) {
  const [at, pick] = useState(null);
  const { bins, width } = data,
    len = spans[range][1];
  const latest = Math.floor(data.at / width) * width;
  const byTime = new Map(bins.map((b) => [b.at, b]));
  const selected = byTime.get(at) || bins.at(-1);
  const anomalies = bins.filter(
    (b) => warned(b) || trouble(b) || slowChecks(b).length,
  );
  const options = Array.from({ length: len }, (_, i) =>
    byTime.get(latest - (len - 1 - i) * width),
  );
  const pickNext = () => {
    const next =
      anomalies.filter((b) => b.at < selected.at).at(-1) || anomalies.at(-1);
    if (next) pick(next.at);
  };
  return (
    <>
      <div className="lh-head">
        <b>
          直连时间线 · 每格{" "}
          {width < 3600 ? width / 60 + " 分钟" : width / 3600 + " 小时"}
        </b>
        <div className="vpn-actions">
          {anomalies.length > 0 && (
            <Button size="small" onClick={pickNext}>
              查看异常 ({anomalies.length})
            </Button>
          )}
          {selected !== bins.at(-1) && (
            <Button size="small" onClick={() => pick(null)}>
              回到最新
            </Button>
          )}
        </div>
      </div>
      <div className="lh-plot" aria-label="直连时间线">
        {options.map((b, i) => {
          const state = !b
            ? "gap"
            : trouble(b)
              ? "bad"
              : slowChecks(b).length
                ? "slow"
                : warned(b)
                  ? "warn"
                  : Object.keys(b.checks).length
                    ? "ok"
                    : "sample";
          if (!b) return <i className="gap" key={i} />;
          const label =
            clock(b.at, true) +
            " " +
            {
              ok: "探测正常",
              warn: "资源事件",
              slow: "慢响应",
              bad: "探测失败",
              sample: "仅采集资源",
            }[state];
          return (
            <button
              key={i}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={b === selected}
              onClick={() => pick(b.at)}
              className={state}
            />
          );
        })}
      </div>
      <div className="lh-key">
        {[
          ["ok", "正常"],
          ["slow", "慢响应"],
          ["warn", "资源事件"],
          ["bad", "探测失败"],
          ["sample", "仅资源"],
          ["gap", "无数据"],
        ].map(([c, t]) => (
          <span key={c}>
            <i className={c} />
            {t}
          </span>
        ))}
      </div>
      <Details bin={selected} />
    </>
  );
}

const originRate = (bytes) => {
  if (bytes == null) return "—";
  const bits = bytes * 8;
  if (bits >= 1e6) return (bits / 1e6).toFixed(2) + " Mbps";
  if (bits >= 1e3) return (bits / 1e3).toFixed(1) + " Kbps";
  return bits + " bps";
};
const originRtt = (us) =>
  us == null ? "—" : fmt(Math.round(us / 10) / 100) + " ms";

function OriginPanel({ origin }) {
  return (
    <section className="lh-origin" aria-label="Cloudflare 回源">
      <div className="lh-head">
        <b>Cloudflare 回源</b>
        <small>VPS 端 · 最近一次采样</small>
      </div>
      <div className="lh-paths">
        {["cdn", "tunnel"].map((key) => {
          const p = origin[key],
            tunnel = key === "tunnel";
          return (
            <div className="lh-path" key={key}>
              <div className="lh-head">
                <b>{tunnel ? "Backbone · QUIC" : "普通橙云 · TCP"}</b>
                <small>{p ? p.count + " 条连接" : "暂未采集"}</small>
              </div>
              {p &&
                (p.count ? (
                  <>
                    <strong>{originRtt(p.medianUs)}</strong>
                    <small>RTT 中位数 · 最高 {originRtt(p.peakUs)}</small>
                    <dl>
                      <div>
                        <dt>VPS 发出</dt>
                        <dd>{originRate(p.tx)}</dd>
                      </div>
                      <div>
                        <dt>VPS 收到</dt>
                        <dd>{originRate(p.rx)}</dd>
                      </div>
                      <div>
                        <dt>{tunnel ? "QUIC 判丢" : "TCP 重传"}</dt>
                        <dd className={p.events > 0 ? "lh-warn" : ""}>
                          {fmt(p.events)}
                          {p.events != null && (tunnel ? " 包" : " 段")}
                        </dd>
                      </div>
                    </dl>
                    {tunnel && <small>{p.sites?.join(" · ")}</small>}
                    {(p.sampled ?? 0) < p.count && (
                      <small>
                        {p.sampled
                          ? "增量覆盖 " + p.sampled + " 条持续连接"
                          : "等待下一次采样计算增量"}
                      </small>
                    )}
                  </>
                ) : (
                  <small className={tunnel ? "lh-warn" : ""}>
                    {tunnel ? "没有已连接的隧道" : "目前没有活跃的回源连接"}
                  </small>
                ))}
            </div>
          );
        })}
      </div>
      <details className="vpn-notes">
        <summary>这段延迟和丢包代表什么？</summary>
        <p>
          普通橙云统计来自 Cloudflare 地址段、连接 VPS 443 端口的 TCP
          连接，包含网站和代理。速率及重传仅计入连续两次采样都在的连接，可能漏掉短连接。无法据此确定接入机房。
        </p>
        <p>
          Backbone 统计 VPS 到所列 Tunnel 机房的 QUIC
          连接。乱序和超时都可能触发判丢。两种计数只反映上一个采样间隔，不能换算成手机端到端丢包率。这里也不包含客户端到橙云的延迟。
        </p>
      </details>
    </section>
  );
}

export default function LinkHealth({ api, paused, revision }) {
  const [range, select] = useState("1h"),
    [state, update] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let dead = false,
      current,
      timer;
    const load = async () => {
      clearTimeout(timer);
      current?.abort();
      if (dead || document.hidden) return;
      const c = (current = new AbortController());
      try {
        const data = await api("status/vpn/health?range=" + range, {
          signal: c.signal,
          cache: "no-store",
        });
        if (dead || c.signal.aborted) return;
        update({ range, data });
        setError("");
      } catch (e) {
        if (!dead && !c.signal.aborted) setError(e.message);
      } finally {
        if (!dead && !paused && current === c && !document.hidden)
          timer = setTimeout(load, 10000);
      }
    };
    const visible = () => {
      if (document.hidden || !paused) load();
    };
    document.addEventListener("visibilitychange", visible);
    load();
    return () => {
      dead = true;
      current?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [api, range, paused, revision]);
  const d = state?.range === range ? state.data : null;
  if (d?.unavailable && !error) return null;
  const usable = !!d?.bins?.length,
    live = usable && !d.stale && !error ? d.live : {};
  const bins = usable ? d.bins : [];
  const cur = [
    ["PPS 超限", fmt(live.pps), "所选时段 " + fmt(sum(bins, "pps"))],
    [
      "带宽超限 · 入 / 出",
      fmt(live.rx) + " / " + fmt(live.tx),
      "所选时段 " + fmt(sum(bins, "rx")) + " / " + fmt(sum(bins, "tx")),
    ],
    ["TCP 重传", fmt(live.retrans), "所选时段 " + fmt(sum(bins, "retrans"))],
    [
      "套接字节流",
      fmt(live.throttle),
      "所选时段 " + fmt(sum(bins, "throttle")),
    ],
  ];
  return (
    <div className="link-health">
      <div className="lh-head">
        <div>
          <b>直连质量</b>
          <small>
            {usable
              ? "最近采集 " + clock(d.at) + " · 每 10 秒记录变化"
              : "加载历史数据"}
          </small>
        </div>
        <div className="lh-tabs" role="group" aria-label="选择历史时段">
          {Object.entries(spans).map(([r, [text]]) => (
            <button
              key={r}
              aria-pressed={range === r}
              onClick={() => select(r)}
            >
              {text}
            </button>
          ))}
        </div>
      </div>
      {error && (
        <p role="status" className="lh-warn">
          {error}，实时读数已隐藏。
        </p>
      )}
      {usable && (
        <>
          {d.stale && <p className="lh-warn">采集已过期，仅显示历史记录。</p>}
          <div className="lh-counters">
            {cur.map(([name, v, h]) => (
              <div key={name}>
                <small>{name}</small>
                <strong>{v}</strong>
                <small>{h}</small>
              </div>
            ))}
          </div>
          {!d.stale && !error && d.origin && <OriginPanel origin={d.origin} />}
          <LinkChart key={range} range={range} data={d} />
          <div className="lh-matrix">
            <b>握手成功率</b>
            <b>
              电脑直连
              <small>
                {d.clientStale ? "未更新 · " : ""}
                {clock(d.clientAt, true)}
              </small>
            </b>
            <b>
              VPS 自测
              <small>
                {d.hostStale ? "未更新 · " : ""}
                {clock(d.hostAt, true)}
              </small>
            </b>
            {Object.entries(transports).map(([k, n]) => (
              <React.Fragment key={k}>
                <span>
                  {n}
                  <small>{k === "quic8443" ? "QUIC + 回包" : "TLS"}</small>
                </span>
                <Rate bins={bins} id={"client_" + k} />
                <Rate bins={bins} id={"host_" + k} />
              </React.Fragment>
            ))}
          </div>
          <div className="lh-head">
            <b>网页可用性 · 电脑经直连节点</b>
          </div>
          <div className="lh-nodes">
            {Object.entries(nodes).map(([k, n]) => (
              <div key={k}>
                <small>{n}</small>
                <Rate bins={bins} id={"client_" + k} />
              </div>
            ))}
          </div>
          <details className="vpn-notes">
            <summary>指标范围和缺测说明</summary>
            <p>
              监测 IPv4。电脑与 VPS 约每 2 分钟检查一次。电脑从 WSL 发起，VPS
              使用内网地址测试本机监听。电脑另用兼容内核逐个访问 gstatic 的
              HTTPS 204
              页面，包含认证和转发。成功率按所选时段统计，耗时为成功样本均值，不能代表手机所在网络。
            </p>
            <p>
              顶部是整台服务器上一次采样间隔内的增量。PPS 和带宽超限是 AWS
              因包速率或带宽限制而排队或丢弃的包数，无法直接换算丢包率。套接字节流来自
              sing-box 进程组。成功探测耗时达到 {slowMs / 1000}{" "}
              秒记为慢响应。每格保留单次最高耗时，慢响应仍计入成功。红色格优先显示探测失败，点格子查看同时发生的慢响应和资源事件。
            </p>
            <p>
              时间按本机时区显示。空白和未采样表示没有数据，计数回退或采集中断会重新取基线。WSL
              离线期间没有新样本，网络恢复后可能补传。
            </p>
          </details>
        </>
      )}
    </div>
  );
}
