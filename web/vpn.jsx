import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Title, Tag } from "animal-island-ui";
import "./vpn.css";
import LinkHealth from "./vpn-health.jsx";

const routes = {
  direct: "直连",
  cdn: "橙云 CDN",
  backbone: "Backbone",
  legacy: "旧入口",
  unknown: "入口待确认",
};
const perPage = 12;
function bytes(n, speed = false) {
  if (n == null) return "—";
  let i = 0;
  while (n >= 1024 && i < 4) {
    i++;
    n /= 1024;
  }
  return (
    n.toLocaleString("zh-CN", { maximumFractionDigits: 1 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB"][i] +
    (speed ? "/s" : "")
  );
}
const pct = (miss, n) => (n ? ((100 * miss) / n).toFixed(1) + "%" : "—");
const total = (f) => (f.up ?? 0) + (f.down ?? 0);
const destination = (f) =>
  f.probe
    ? "UDP 探测 #" + f.port
    : f.target ||
      f.ip ||
      (f.route === "legacy" ? "旧连接 #" + f.id.slice(-6) : "域名未提供");
function DomainCheck({ api }) {
  const [active, start] = useState(false),
    [stats, setStats] = useState(null);
  useEffect(() => {
    if (!active) return;
    let dead = false,
      timer,
      current;
    let count = 0,
      miss = 0,
      via = 0,
      samples = [];
    async function echo() {
      const nonce = Array.from(
        crypto.getRandomValues(new Uint8Array(12)),
        (n) => n.toString(16).padStart(2, "0"),
      ).join("");
      current = new AbortController();
      const limit = setTimeout(() => current.abort(), 4000);
      const began = performance.now();
      try {
        const data = await api("status/vpn/echo?nonce=" + nonce, {
          signal: current.signal,
          cache: "no-store",
        });
        if (data.nonce !== nonce) throw Error();
        samples.push(Math.round(performance.now() - began));
        if (data.via) via++;
      } catch {
        miss++;
      } finally {
        clearTimeout(limit);
      }
      if (dead) return;
      count++;
      const ordered = [...samples].sort((a, b) => a - b);
      setStats({
        count,
        miss,
        via,
        median: ordered[Math.floor(ordered.length / 2)],
      });
      if (count < 12) timer = setTimeout(echo, 500);
      else start(false);
    }
    const stop = () => {
      if (document.hidden) start(false);
    };
    document.addEventListener("visibilitychange", stop);
    echo();
    return () => {
      dead = true;
      current?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [active, api]);
  const hit = stats && stats.count - stats.miss;
  return (
    <div className="vpn-test">
      <div>
        <strong>本机到栖站 · {location.hostname}</strong>
        <p>
          {stats
            ? (hit
                ? (stats.via === hit
                    ? "已匹配 VPS 出口"
                    : stats.via
                      ? "出口发生变化"
                      : "未确认经过本机 VPN") +
                  " · 中位 " +
                  stats.median +
                  " ms"
                : "暂无有效回包") +
              " · 请求失败 " +
              stats.miss +
              "/" +
              stats.count +
              "（" +
              pct(stats.miss, stats.count) +
              "）"
            : "从当前浏览器经域名往返 12 次，包含设备到边缘和回源。仅测本页所用路径。"}
        </p>
      </div>
      <Button
        size="small"
        onClick={() => {
          if (!active) setStats(null);
          start(!active);
        }}
      >
        {active ? "停止检测" : "检测域名链路"}
      </Button>
    </div>
  );
}
function TargetCheck({ flow, close }) {
  const dialog = useRef(null),
    frame = useRef(null);
  const [running, setRunning] = useState(false);
  const [samples, setSamples] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    const modal = dialog.current;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    if (!running) return;
    let count = 0,
      timer;
    function stop(msg) {
      setError(msg);
      setRunning(false);
    }
    function arm() {
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          stop("连接已结束、目标不可检测或检测窗口超时，请刷新连接后重试。"),
        8500,
      );
    }
    function receive(event) {
      if (
        !frame.current ||
        event.source !== frame.current.contentWindow ||
        event.origin !== "null" ||
        event.data?.host !== flow.target
      )
        return;
      const { sample } = event.data;
      if (sample !== null && (!Number.isFinite(sample) || sample < 0)) return;
      setSamples((s) => [...s, sample]);
      if (++count === 6) setRunning(false);
      else arm();
    }
    function hide() {
      if (document.hidden) stop("页面进入后台，已停止检测。");
    }
    window.addEventListener("message", receive);
    document.addEventListener("visibilitychange", hide);
    arm();
    const el = frame.current;
    el.onload = () => el.contentWindow?.postMessage(flow.target, "*");
    el.src = "/portal-api/status/vpn/target?id=" + encodeURIComponent(flow.id);
    return () => {
      clearTimeout(timer);
      el.onload = null;
      window.removeEventListener("message", receive);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [running, flow]);
  const ordered = samples.filter((n) => n !== null).sort((a, b) => a - b);
  const miss = samples.length - ordered.length;
  return (
    <dialog
      ref={dialog}
      onCancel={close}
      className="vpn-dialog"
      aria-label="检测访问目标"
    >
      <h3>本机到 {flow.target}</h3>
      <p>
        {flow.protocol} · {routes[flow.route]} · {flow.entry || "入口域名未知"}
      </p>
      <p>
        确认后，当前浏览器向该域名首页发出 6 次 HTTPS HEAD 请求，不带 Cookie
        和来源页。请确保当前设备也用这条线路访问该域名。
      </p>
      <p>
        新请求遵循设备分流规则。跨域跳转、浏览器拦截和超时可能计入失败。结果仅代表本次检测，无法推算原连接的
        IP 丢包。
      </p>
      {running && (
        <iframe
          hidden
          title="目标链路检测"
          ref={frame}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
        />
      )}
      {error && <p role="alert">{error}</p>}
      <p role="status">
        {samples.length ? (
          <strong>
            请求失败 {miss}/{samples.length}（{pct(miss, samples.length)}） ·{" "}
            {ordered.length
              ? "中位 " + ordered[Math.floor(ordered.length / 2)] + " ms"
              : "暂无有效响应"}
          </strong>
        ) : running ? (
          "检测中…"
        ) : null}
      </p>
      <div className="vpn-actions">
        <Button size="small" onClick={close}>
          {running ? "停止并关闭" : "关闭"}
        </Button>
        {!running && (
          <Button
            type="primary"
            size="small"
            onClick={() => {
              setSamples([]);
              setError("");
              setRunning(true);
            }}
          >
            {samples.length ? "重新检测" : "开始检测"}
          </Button>
        )}
      </div>
    </dialog>
  );
}

function Disconnect({ flow, submit, cancel, busy }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="vpn-dialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) cancel();
      }}
      aria-label="确认断开 VPN 连接"
    >
      <h3>断开这条连接？</h3>
      <p>
        {flow.protocol} · {routes[flow.route]} · {destination(flow)}:{flow.port}
      </p>
      <p>只结束所选连接。应用可能自动重连，节点和订阅保持有效。</p>
      <div className="vpn-actions">
        <Button size="small" disabled={busy} onClick={cancel}>
          取消
        </Button>
        <Button
          size="small"
          type="primary"
          loading={busy}
          disabled={busy}
          onClick={submit}
        >
          确认断开
        </Button>
      </div>
    </dialog>
  );
}

function Quality({ flow }) {
  const h = flow.heartbeat;
  const d = flow.datagram;
  if (d)
    return (
      <div>
        <strong>丢包 {pct(d.miss, d.count)}</strong>
        <small>
          UDP {d.miss}/{d.count} · 中位 {d.rttMs} ms
        </small>
      </div>
    );
  if (!h)
    return (
      <div>
        <strong>—</strong>
        <small>{flow.probe ? "等待探测回执" : "无端点样本"}</small>
      </div>
    );
  if (h.rttMs == null)
    return (
      <div>
        <strong>—</strong>
        <small>{h.count ? "尚无心跳应答" : "等待首个心跳"}</small>
      </div>
    );
  return (
    <div>
      <strong>{h.rttMs} ms</strong>
      <small>
        心跳超时 {pct(h.miss, h.count)} · {h.miss}/{h.count}
      </small>
    </div>
  );
}

export default function VPN({ api }) {
  const [revision, bump] = useState(0);
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [paused, pause] = useState(false);
  const [term, search] = useState(""),
    [route, changeRoute] = useState(""),
    [order, sort] = useState("speed"),
    [index, page] = useState(0);
  const [checking, check] = useState(null);
  const [choice, choose] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const refresh = useRef(() => {}),
    section = useRef(null);
  useEffect(() => {
    if (location.hash === "#vpn") section.current.scrollIntoView();
  }, []);
  useEffect(() => {
    let dead = false,
      timer,
      current;
    async function update(manual = false) {
      clearTimeout(timer);
      if (dead || document.hidden || (!manual && paused)) return;
      current?.abort();
      const c = (current = new AbortController());
      try {
        const next = await api("status/vpn", { signal: c.signal });
        if (!dead && !c.signal.aborted) {
          setData(next);
          setError("");
        }
      } catch (e) {
        if (!dead && !c.signal.aborted) {
          setError(e.message);
          setData(null);
        }
      } finally {
        if (!dead && !paused && current === c && !document.hidden)
          timer = setTimeout(update, 2000);
      }
    }
    refresh.current = () => update(true);
    const state = () => {
      if (document.hidden) {
        clearTimeout(timer);
        current?.abort();
      } else update();
    };
    document.addEventListener("visibilitychange", state);
    update();
    return () => {
      dead = true;
      clearTimeout(timer);
      current?.abort();
      document.removeEventListener("visibilitychange", state);
    };
  }, [api, paused]);
  const rows = data?.rows || [];
  const filter = term.trim().toLowerCase();
  const shown = rows
    .filter(
      (f) =>
        (!route || f.route === route) &&
        [
          f.target,
          f.source,
          f.ip,
          f.entry,
          f.protocol,
          f.network,
          destination(f),
        ]
          .join(" ")
          .toLowerCase()
          .includes(filter),
    )
    .sort(
      (a, b) =>
        (order === "speed"
          ? total(b) - total(a)
          : order === "amount"
            ? b.upload + b.download - a.upload - a.download
            : order === "domain"
              ? destination(a).localeCompare(destination(b))
              : 0) ||
        b.start.localeCompare(a.start) ||
        a.id.localeCompare(b.id),
    );
  const pages = Math.max(1, Math.ceil(shown.length / perPage)),
    at = Math.min(index, pages - 1);
  const sum = (field) =>
    shown.some((f) => f[field] != null)
      ? bytes(
          shown.reduce((v, f) => v + (f[field] ?? 0), 0),
          true,
        )
      : "—";
  async function disconnect() {
    if (busy) return;
    setBusy(true);
    try {
      await api("status/vpn/close", {
        method: "POST",
        body: { id: choice.id },
      });
      setNotice("已断开 " + destination(choice) + " 的所选连接。");
    } catch (e) {
      setNotice(e.message);
    } finally {
      choose(null);
      setBusy(false);
      refresh.current();
    }
  }
  return (
    <section
      id="vpn"
      ref={section}
      aria-label="VPN 连接"
      className="vpn-section"
    >
      <Card className="vpn-card">
        <div className="vpn-head">
          <Title variant="tab" color="app-teal" size="small">
            VPN 连接
          </Title>
          <div className="vpn-actions">
            <span className="muted">
              {data && new Date(data.at).toLocaleTimeString("zh-CN")}{" "}
              {paused ? "已暂停" : "每 2 秒更新"}
            </span>
            <Button size="small" onClick={() => pause(!paused)}>
              {paused ? "继续更新" : "暂停更新"}
            </Button>
            <Button
              size="small"
              onClick={() => {
                refresh.current();
                bump((n) => n + 1);
              }}
            >
              刷新连接
            </Button>
          </div>
        </div>
        <LinkHealth api={api} paused={paused} revision={revision} />
        <DomainCheck api={api} />
        {data?.limited && (
          <p className="muted">
            当前仅读取旧入口的 TCP 速率。新入口尚未接管，无法识别目标域名、UDP
            流量或单独断开。
          </p>
        )}
        <details className="vpn-notes">
          <summary>丢包检测和统计范围</summary>
          <p>
            上下行按每条代理连接的有效载荷增量计算。左侧是 VPN
            入口，右侧是代理访问的目标。客户端未提供域名且无法识别时只显示目标
            IP。
          </p>
          <p>
            WebSocket 心跳经过所选入口，按最近 30 次回包统计，超过 4
            秒记为超时。同一隧道的连接共享心跳。TCP
            重传、设备休眠、边缘代答都可能影响读数，不能据此推算网站的 IP
            丢包率。
          </p>
          <p>
            手机和电脑可点「检测域名链路」。使用 Shadowrocket
            时，让当前域名走代理，再检查是否匹配 VPS 出口。请求失败率仅反映本次
            HTTPS 测试。
          </p>
          {data && !data.limited && (
            <p>
              Windows 可在启用 FlClash 的电脑上运行{" "}
              <a href="/portal-api/status/vpn/probe.ps1" download>
                下载的 UDP 探测脚本
              </a>
              。默认使用本地 SOCKS5 端口 7890，其他端口可传入 -Port。请选支持
              UDP 的节点。发送 40 个数据报，3
              秒未返回记为丢失，按脚本显示的编号查找探测连接。结果只归属该测试流，其他连接无测量时留空。
            </p>
          )}
        </details>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {data ? (
          <>
            <div className="vpn-summary">
              <div>
                <small>筛选连接 / 当前总数</small>
                <strong>
                  {shown.length} / {rows.length}
                </strong>
              </div>
              <div>
                <small>↓ 下载</small>
                <strong>{sum("down")}</strong>
              </div>
              <div>
                <small>↑ 上传</small>
                <strong>{sum("up")}</strong>
              </div>
              <div>
                <small>目标域名</small>
                <strong>
                  {new Set(shown.map((f) => f.target).filter(Boolean)).size}
                </strong>
              </div>
            </div>
            <div className="vpn-filters">
              <input
                type="search"
                aria-label="搜索连接"
                value={term}
                placeholder="域名、来源 IP、协议或探测编号"
                onChange={(e) => {
                  search(e.target.value);
                  page(0);
                }}
              />
              <select
                aria-label="入口线路"
                value={route}
                onChange={(e) => {
                  changeRoute(e.target.value);
                  page(0);
                }}
              >
                <option value="">全部线路</option>
                {Object.entries(routes).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <select
                aria-label="连接排序"
                value={order}
                onChange={(e) => {
                  sort(e.target.value);
                  page(0);
                }}
              >
                <option value="speed">当前网速</option>
                <option value="amount">累计流量</option>
                <option value="time">最新建立</option>
                <option value="domain">目标域名</option>
              </select>
            </div>
            <div className="vpn-grid vpn-labels">
              <span>入口 · 来源 IP</span>
              <span>访问目标 · 端口</span>
              <span>下载 / 上传</span>
              <span>链路采样</span>
              <span>操作</span>
            </div>
            {shown.slice(at * perPage, (at + 1) * perPage).map((f) => (
              <article className="vpn-grid vpn-flow" key={f.id}>
                <div>
                  <Tag color={f.route === "direct" ? "app-green" : "app-blue"}>
                    {routes[f.route]}
                  </Tag>{" "}
                  <b>{f.protocol}</b>
                  <small>{f.entry || "入口域名未知"}</small>
                  <small>{f.source || "来源未上报"}</small>
                </div>
                <div>
                  <strong>{destination(f)}</strong>
                  <small>
                    {f.target && f.ip ? f.ip + " · " : null}
                    {f.network.toUpperCase()} {f.port || ""}
                  </small>
                  <small>
                    {f.route === "legacy"
                      ? "传输层采样"
                      : new Date(f.start).toLocaleString("zh-CN") + " 建立"}
                  </small>
                </div>
                <div className="vpn-rate">
                  <b>↓ {bytes(f.down, true)}</b>
                  <b>↑ {bytes(f.up, true)}</b>
                  <small>共 {bytes(f.upload + f.download)}</small>
                </div>
                <div>
                  <Quality flow={f} />
                  {f.port === 443 &&
                    f.target &&
                    f.target !== location.hostname && (
                      <button
                        className="vpn-endpoint"
                        type="button"
                        aria-label={"检测目标 " + f.target}
                        onClick={() => check(f)}
                      >
                        检测目标
                      </button>
                    )}
                </div>
                {f.route === "legacy" ? (
                  <small>只读</small>
                ) : (
                  <Button
                    size="small"
                    aria-label={"断开 " + destination(f)}
                    onClick={() => {
                      choose(f);
                      setNotice("");
                    }}
                  >
                    断开
                  </Button>
                )}
              </article>
            ))}
            {!shown.length && (
              <p className="muted">
                {rows.length ? "没有匹配的连接" : "当前没有活跃的 VPN 连接"}
              </p>
            )}
            {pages > 1 && (
              <div className="vpn-pages">
                <Button
                  size="small"
                  disabled={!at}
                  onClick={() => page(at - 1)}
                >
                  上一页
                </Button>
                {at + 1} / {pages}
                <Button
                  size="small"
                  disabled={at === pages - 1}
                  onClick={() => page(at + 1)}
                >
                  下一页
                </Button>
              </div>
            )}
          </>
        ) : (
          !error && <p>正在读取 VPN 连接…</p>
        )}
        {checking && <TargetCheck flow={checking} close={() => check(null)} />}
        {choice && (
          <Disconnect
            flow={choice}
            cancel={() => choose(null)}
            submit={disconnect}
            busy={busy}
          />
        )}
      </Card>
    </section>
  );
}
