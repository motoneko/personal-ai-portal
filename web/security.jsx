import React, { useState, useEffect, useRef } from "react";
import { Button, Card, Input, Select, Tag } from "animal-island-ui";
import L from "leaflet";
import SecurityGuard from "./security-guard.jsx";
import "leaflet/dist/leaflet.css";
import world from "world-atlas/countries-110m.json";
import { feature } from "topojson-client";
import { usePortalTheme } from "./theme-picker.jsx";
// Keep dateline-crossing islands together instead of drawing a line across the world.
const countries = feature(world, world.objects.countries);
for (const country of countries.features) {
  const rings =
    country.geometry.type === "Polygon"
      ? country.geometry.coordinates
      : country.geometry.coordinates.flat();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      while (ring[i][0] - ring[i - 1][0] > 180) ring[i][0] -= 360;
      while (ring[i][0] - ring[i - 1][0] < -180) ring[i][0] += 360;
    }
  }
}
const names = {
  request_rejected: "HTTP 请求被拒绝或失败",
  visit: "页面访问",
  login_failed: "密码验证失败",
  login_success: "登录成功",
  global_throttle: "登录限流",
  login_blocked: "封禁期间尝试登录",
  ban: "触发封禁",
  unban: "解除封禁",
  probe: "疑似敏感路径扫描",
  origin_rejected: "来源校验拒绝",
};
const emptyFilters = {
  exclude_ip: "",
  route: "",
  method: "",
  status: "",
  banned: "",
  from: "",
  to: "",
};
const eventOptions = [
  ["all", "全部记录"],
  ["visit", "页面访问"],
  ["rejected", "HTTP 请求失败"],
  ["login", "登录与验证"],
  ["attack", "疑似扫描与安全事件"],
  ...Object.entries(names).filter(
    ([key]) => !["visit", "request_rejected"].includes(key),
  ),
].map(([key, label]) => ({ key, label }));
const clock = (t) =>
  t ? new Date(Number(t) * 1000).toLocaleString() : "尚未收到";
export default function Security({ api }) {
  const appearance = usePortalTheme();
  const [hours, setHours] = useState("24"),
    [kind, setKind] = useState("all"),
    [ip, setIP] = useState(""),
    [draft, setDraft] = useState(""),
    [data, setData] = useState(null),
    [records, setRecords] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [cursor, setCursor] = useState(0),
    [filters, setFilters] = useState(emptyFilters),
    [editing, setEditing] = useState(emptyFilters),
    [advanced, setAdvanced] = useState(false),
    [autoRefresh, setAutoRefresh] = useState(true),
    [selected, setSelected] = useState(null);
  const expanded = useRef(false);
  const autoRefreshEnabled = useRef(autoRefresh);
  autoRefreshEnabled.current = autoRefresh;
  const container = useRef(),
    map = useRef(),
    markers = useRef(),
    land = useRef(),
    sequence = useRef(0),
    alive = useRef(true);
  async function load(before = 0) {
    const seq = ++sequence.current;
    setBusy(true);
    try {
      const query = new URLSearchParams({
        hours,
        kind,
        ip,
        before: String(before),
      });
      for (const [key, value] of Object.entries(filters)) {
        if (value)
          query.set(
            key,
            key === "from" || key === "to"
              ? String(Math.floor(new Date(value).getTime() / 1000))
              : value,
          );
      }
      if (before && data?.range) {
        query.set("from", String(data.range.from));
        query.set("to", String(data.range.to));
        query.set("snapshot", String(data.snapshot));
      }
      const d = await api(`security?${query}`);
      if (!alive.current || seq !== sequence.current) return;
      expanded.current = !!before;
      setData(d);
      setRecords((old) => (before ? [...old, ...d.records] : d.records));
      setCursor(d.next);
      setError("");
    } catch (e) {
      if (alive.current && seq === sequence.current) setError(e.message);
    } finally {
      if (alive.current && seq === sequence.current) setBusy(false);
    }
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      sequence.current++;
    };
  }, []);
  useEffect(() => {
    setRecords([]);
    setCursor(0);
    setData(null);
    setSelected(null);
    expanded.current = false;
    load();
    const timer = setInterval(() => {
      if (autoRefreshEnabled.current && !document.hidden && !expanded.current)
        load();
    }, 60000);
    return () => {
      clearInterval(timer);
      sequence.current++;
    };
  }, [hours, kind, ip, filters]);
  useEffect(() => {
    const m = L.map(container.current, {
      minZoom: 0,
      zoomSnap: 0.25,
      maxZoom: 7,
      worldCopyJump: false,
      zoomControl: false,
      maxBounds: [
        [-85, -190],
        [85, 190],
      ],
      maxBoundsViscosity: 0.8,
    }).setView([20, 0], 2);
    map.current = m;
    L.control.zoom({ position: "topright" }).addTo(m);
    land.current = L.geoJSON(countries, {
      style: {
        color: "#c6b998",
        weight: 0.8,
        fillColor: "#e9e2c9",
        fillOpacity: 1,
      },
      interactive: false,
      attribution: "Natural Earth / world-atlas",
    }).addTo(m);
    markers.current = L.layerGroup().addTo(m);
    let fittedWidth = 0;
    const observer = new ResizeObserver(() => {
      m.invalidateSize();
      const width = container.current.clientWidth;
      if (width && width !== fittedWidth) {
        m.fitBounds(
          [
            [-60, -180],
            [80, 180],
          ],
          { padding: [8, 8], animate: false },
        );
        fittedWidth = width;
      }
    });
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    land.current?.setStyle(
      appearance.resolved === "dark"
        ? { color: "#64765d", fillColor: "#354330" }
        : { color: "#c6b998", fillColor: "#e9e2c9" },
    );
  }, [appearance.resolved]);
  useEffect(() => {
    if (!markers.current) return;
    markers.current.clearLayers();
    for (const p of data?.points || []) {
      if (!p.location) continue;
      const loc = p.location;
      const node = document.createElement("div");
      node.className = "security-popup";
      node.textContent = `${p.ip}\n${loc.country} ${loc.city}\n${p.count} 条记录 · ${p.failed} 次密码失败 · ${p.suspicious} 次安全事件\n点击圆点筛选此 IP`;
      L.circleMarker([loc.lat, loc.lon], {
        radius: Math.min(20, 5 + Math.log2(1 + p.count) * 2),
        color:
          appearance.resolved === "dark"
            ? p.suspicious
              ? "#ffaca0"
              : p.failed
                ? "#f0cf7f"
                : "#9ed8bd"
            : p.suspicious
              ? "#a64b3e"
              : p.failed
                ? "#a87328"
                : "#387c70",
        fillOpacity: 0.7,
        weight: 2,
      })
        .bindTooltip(node, { direction: "top" })
        .on("click", () => {
          setIP(p.ip);
          setDraft(p.ip);
        })
        .addTo(markers.current);
    }
  }, [data, appearance.resolved]);
  const s = data?.summary || {};
  const breakdowns = data?.breakdowns || {};
  const timeline = breakdowns.timeline || [];
  const peak = Math.max(1, ...timeline.map((b) => b.total));
  function applyFilters(e) {
    e.preventDefault();
    if (!!editing.from !== !!editing.to) {
      setError("请同时选择开始和结束时间。");
      return;
    }
    if (
      editing.from &&
      (new Date(editing.to) < new Date(editing.from) ||
        new Date(editing.to) - new Date(editing.from) > 30 * 86400000 ||
        new Date(editing.to) > Date.now() + 60000)
    ) {
      setError("请选择不超过 30 天、结束时间不晚于当前时间的范围。");
      return;
    }
    setIP(draft.trim());
    setFilters({ ...editing });
    setError("");
  }
  function setFilter(key, value) {
    setFilters((f) => ({ ...f, [key]: value }));
    setEditing((f) => ({ ...f, [key]: value }));
  }
  function reset() {
    setHours("24");
    setKind("all");
    setIP("");
    setDraft("");
    setFilters({ ...emptyFilters });
    setEditing({ ...emptyFilters });
    setError("");
  }
  function rank(title, field, label, onPick) {
    const entries = breakdowns[field] || [];
    return (
      <Card>
        <div className="section-heading">
          <h2>{title}</h2>
          <span className="muted">前 12 项</span>
        </div>
        <ol className="security-ranking">
          {entries.map((item) => (
            <li key={item.key}>
              <Button type="text" onClick={() => onPick(item.key)}>
                {label(item.key)}
              </Button>
              <strong>{item.count.toLocaleString()}</strong>
            </li>
          ))}
        </ol>
        {!entries.length && <p className="muted">当前范围内暂无记录。</p>}
      </Card>
    );
  }
  return (
    <div className="security-page">
      <div className="section-heading">
        <div>
          <span className="eyebrow">ISLAND OBSERVATORY</span>
          <h1>访问与安全</h1>
          <p className="muted">看看谁来到小岛，也看清每一次被拦下的尝试。</p>
        </div>
        <Button loading={busy} onClick={() => load()}>
          刷新记录
        </Button>
      </div>
      <SecurityGuard api={api} />
      <Card className="security-filter-card">
        <form onSubmit={applyFilters}>
          <div className="security-filters">
            <Select
              aria-label="记录时间范围"
              value={hours}
              onChange={(v) => {
                setHours(v);
                setFilters((f) => ({ ...f, from: "", to: "" }));
                setEditing((f) => ({ ...f, from: "", to: "" }));
              }}
              options={[
                { key: "1", label: "最近 1 小时" },
                { key: "24", label: "最近 24 小时" },
                { key: "168", label: "最近 7 天" },
                { key: "720", label: "最近 30 天" },
              ]}
            />
            <Select
              aria-label="记录类型"
              value={kind}
              onChange={setKind}
              options={eventOptions}
            />
            <Input
              className="security-ip-filter"
              aria-label="来源 IP 筛选"
              placeholder="输入完整 IPv4 / IPv6"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setIP(draft.trim());
              }}
            />
            <Button onClick={() => setIP(draft.trim())}>筛选 IP</Button>
            <Button
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              高级筛选
            </Button>
            {ip && (
              <Button
                onClick={() => {
                  setDraft("");
                  setIP("");
                }}
              >
                清除 IP
              </Button>
            )}
          </div>
          {advanced && (
            <div className="security-advanced">
              <label>
                访问入口
                <Input
                  aria-label="访问入口筛选"
                  placeholder="精确匹配，如 /notes/"
                  value={
                    editing.route === "(auth)" ? "身份验证" : editing.route
                  }
                  onChange={(e) =>
                    setEditing({
                      ...editing,
                      route:
                        e.target.value === "身份验证"
                          ? "(auth)"
                          : e.target.value,
                    })
                  }
                />
              </label>
              <label>
                排除来源 IP
                <Input
                  aria-label="排除来源 IP"
                  placeholder="多个地址用逗号分隔"
                  value={editing.exclude_ip}
                  onChange={(e) =>
                    setEditing({ ...editing, exclude_ip: e.target.value })
                  }
                />
              </label>
              <label>
                HTTP 方法
                <Select
                  aria-label="HTTP 方法"
                  value={editing.method}
                  onChange={(v) => setEditing({ ...editing, method: v })}
                  options={[
                    { key: "", label: "全部方法" },
                    ...[
                      "GET",
                      "HEAD",
                      "POST",
                      "PUT",
                      "PATCH",
                      "DELETE",
                      "OPTIONS",
                      "CONNECT",
                      "TRACE",
                    ].map((v) => ({ key: v, label: v })),
                  ]}
                />
              </label>
              <label>
                HTTP 状态
                <Select
                  aria-label="HTTP 状态类别"
                  value={
                    ["", "none", "1xx", "2xx", "3xx", "4xx", "5xx"].includes(
                      editing.status,
                    )
                      ? editing.status
                      : "exact"
                  }
                  onChange={(v) =>
                    setEditing({
                      ...editing,
                      status: v === "exact" ? "403" : v,
                    })
                  }
                  options={[
                    { key: "", label: "全部状态" },
                    { key: "none", label: "无 HTTP 状态（认证日志）" },
                    ...["1xx", "2xx", "3xx", "4xx", "5xx"].map((v) => ({
                      key: v,
                      label: v,
                    })),
                    { key: "exact", label: "指定状态码" },
                  ]}
                />
              </label>
              {editing.status &&
                !["none", "1xx", "2xx", "3xx", "4xx", "5xx"].includes(
                  editing.status,
                ) && (
                  <label>
                    具体状态码
                    <Input
                      aria-label="具体状态码"
                      inputMode="numeric"
                      value={editing.status}
                      onChange={(e) =>
                        setEditing({ ...editing, status: e.target.value })
                      }
                    />
                  </label>
                )}
              <label>
                来源封禁状态
                <Select
                  aria-label="来源封禁状态"
                  value={editing.banned}
                  onChange={(v) => setEditing({ ...editing, banned: v })}
                  options={[
                    { key: "", label: "全部来源" },
                    { key: "active", label: "当前仍被封禁的 IP" },
                  ]}
                />
              </label>
              <label>
                开始时间（本机时区）
                <Input
                  aria-label="开始时间"
                  type="datetime-local"
                  value={editing.from}
                  onChange={(e) =>
                    setEditing({ ...editing, from: e.target.value })
                  }
                />
              </label>
              <label>
                结束时间（本机时区）
                <Input
                  aria-label="结束时间"
                  type="datetime-local"
                  value={editing.to}
                  onChange={(e) =>
                    setEditing({ ...editing, to: e.target.value })
                  }
                />
              </label>
            </div>
          )}
          <div className="security-filter-actions">
            <Button type="primary" onClick={applyFilters}>
              应用筛选
            </Button>
            <Button onClick={reset}>重置筛选</Button>
            {data?.viewerIP && (
              <Button onClick={() => setFilter("exclude_ip", data.viewerIP)}>
                排除我的 IP
              </Button>
            )}
            <Button
              type="text"
              aria-pressed={autoRefresh}
              onClick={() => setAutoRefresh(!autoRefresh)}
            >
              自动刷新：{autoRefresh ? "开启" : "关闭"}
            </Button>
          </div>
        </form>
        <div className="security-active-filters" aria-label="当前筛选条件">
          <Tag>{filters.from ? "自定义时间" : `最近 ${hours} 小时`}</Tag>
          {kind !== "all" && (
            <Tag>{eventOptions.find((o) => o.key === kind)?.label || kind}</Tag>
          )}
          {ip && <Tag>IP · {ip}</Tag>}
          {Object.entries(filters)
            .filter(([k, v]) => v && !["from", "to"].includes(k))
            .map(([k, v]) => (
              <Tag key={k}>
                {
                  {
                    route: "入口",
                    exclude_ip: "排除 IP",
                    method: "方法",
                    status: "状态",
                    banned: "封禁",
                  }[k]
                }{" "}
                ·{" "}
                {v === "active" ? "当前封禁" : v === "(auth)" ? "身份验证" : v}
              </Tag>
            ))}
        </div>
        <p className="muted">
          筛选作用于下方统计、趋势、排行、地图和事件记录。时间按本机时区显示；自定义范围最长
          30 天。
        </p>
      </Card>
      {error && (
        <p role="alert" className="security-error">
          {error}
        </p>
      )}
      <div className="security-stats">
        {[
          ["全部记录", s.total],
          ["页面访问", s.visits],
          ["来源 IP", s.ips],
          ["密码失败", s.failed],
          ["安全事件", s.suspected],
          ["登录成功", s.successful],
          ["HTTP 请求失败", s.rejected],
          ["访问入口数", s.routes],
        ].map(([label, value]) => (
          <Card key={label}>
            <span>{label}</span>
            <strong>{value ?? "—"}</strong>
          </Card>
        ))}
      </div>
      <Card>
        <div className="section-heading">
          <h2>全球来源地图</h2>
          <span className="muted">
            绿色：访问 · 黄色：密码失败 · 红色：安全事件
          </span>
        </div>
        <div
          className="security-map"
          ref={container}
          role="region"
          aria-label="全球来源 IP 地图"
        />
        <p className="muted">
          位置为 IP
          数据库估算，可能是运营商或代理出口，不代表个人精确位置。点击来源圆点可筛选记录。最多展示
          500 个来源；当前 {data?.located || 0} 个可定位，
          {Math.max(0, (data?.points?.length || 0) - (data?.located || 0))}{" "}
          个未定位。
        </p>
        <p className="muted">
          地图：
          <a href="https://leafletjs.com/" target="_blank" rel="noreferrer">
            Leaflet
          </a>{" "}
          · 地理数据：
          <a href="https://db-ip.com" target="_blank" rel="noreferrer">
            IP Geolocation by DB-IP
          </a>
          {data && !data.geoReady && " · 本地定位库尚未就绪，IP 记录仍可查看。"}
        </p>
      </Card>
      <Card>
        <div className="section-heading">
          <div>
            <h2>记录趋势</h2>
            <p className="muted">
              {breakdowns.bucketSeconds === 86400 ? "每天" : "每小时"}记录数量 ·
              最近事件 {clock(s.latest)}
            </p>
          </div>
          <Tag>
            {data?.range
              ? `${clock(data.range.from)} — ${clock(data.range.to)}`
              : "等待数据"}
          </Tag>
        </div>
        <div
          className="security-trend"
          role="img"
          aria-label={`记录趋势，共 ${s.total || 0} 条记录`}
        >
          {timeline.map((b) => (
            <div
              className="security-trend-column"
              key={b.at}
              title={`${clock(b.at)}：${b.total} 条，密码失败 ${b.failed} 次，安全事件 ${b.suspected} 次`}
            >
              <div className="security-trend-track">
                <span style={{ height: `${(b.total / peak) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
        {timeline.length > 0 && (
          <div className="security-trend-labels">
            <span>{clock(timeline[0].at)}</span>
            <span>峰值 {peak === 1 && !s.total ? 0 : peak} 条</span>
            <span>{clock(timeline.at(-1).at)}</span>
          </div>
        )}
        <p className="muted">
          按 UTC
          整点或整日分桶，以本机时间显示。首尾时段只统计筛选范围内的记录。
        </p>
        <details className="security-trend-details">
          <summary>查看每个时段的数据</summary>
          <div className="security-table-wrap">
            <table className="security-data-table">
              <thead>
                <tr>
                  <th>时段开始</th>
                  <th>全部记录</th>
                  <th>密码失败</th>
                  <th>安全事件</th>
                </tr>
              </thead>
              <tbody>
                {timeline.map((b) => (
                  <tr key={b.at}>
                    <td>{clock(b.at)}</td>
                    <td>{b.total}</td>
                    <td>{b.failed}</td>
                    <td>{b.suspected}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </Card>
      <div className="security-insights">
        {rank(
          "访问入口排行",
          "route",
          (v) => v || "身份验证",
          (v) => setFilter("route", v || "(auth)"),
        )}
        {rank(
          "事件分布",
          "kind",
          (v) => names[v] || v,
          (v) => setKind(v === "request_rejected" ? "rejected" : v),
        )}
        {rank(
          "HTTP 状态分布",
          "status",
          (v) => (v === "0" ? "无 HTTP 状态" : v),
          (v) => setFilter("status", v === "0" ? "none" : v),
        )}
      </div>
      <Card>
        <div className="section-heading">
          <h2>高频来源 IP</h2>
          <span className="muted">
            前 12 个来源 · 包含未定位来源 · 点击 IP 下钻
          </span>
        </div>
        <div className="security-table-wrap">
          <table className="security-data-table">
            <thead>
              <tr>
                <th>来源 IP</th>
                <th>位置</th>
                <th>记录数</th>
                <th>密码失败</th>
                <th>安全事件</th>
                <th>首次 / 最近出现</th>
              </tr>
            </thead>
            <tbody>
              {(data?.points || []).slice(0, 12).map((p) => (
                <tr key={p.ip}>
                  <td>
                    <Button
                      type="text"
                      onClick={() => {
                        setIP(p.ip);
                        setDraft(p.ip);
                      }}
                    >
                      {p.ip}
                    </Button>
                  </td>
                  <td>
                    {p.location
                      ? `${p.location.country} ${p.location.city}`
                      : "未定位 / 内网"}
                  </td>
                  <td>{p.count}</td>
                  <td>{p.failed}</td>
                  <td>{p.suspicious}</td>
                  <td>
                    {clock(p.first)}
                    <br />
                    {clock(p.last)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!data?.points?.length && <p className="muted">当前范围内暂无来源。</p>}
      </Card>
      <Card>
        <div className="section-heading">
          <h2>事件记录</h2>
          <span className="muted">
            已显示 {records.length} / {s.total || 0} 条 · 按采集顺序倒序
          </span>
        </div>
        <div className="security-table-wrap">
          <table className="security-table">
            <thead>
              <tr>
                {[
                  "时间",
                  "事件",
                  "来源 IP",
                  "大致位置",
                  "访问入口",
                  "HTTP",
                  "详情",
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.map((r) => (
                <tr key={r.id}>
                  <td>{clock(r.at)}</td>
                  <td>
                    <Tag
                      color={
                        r.kind === "probe" || r.kind === "ban"
                          ? "app-orange"
                          : r.kind === "login_failed"
                            ? "app-yellow"
                            : "app-teal"
                      }
                    >
                      {names[r.kind] || r.kind}
                    </Tag>
                  </td>
                  <td>
                    <Button
                      type="text"
                      onClick={() => {
                        setIP(r.ip);
                        setDraft(r.ip);
                      }}
                    >
                      {r.ip}
                    </Button>
                  </td>
                  <td>
                    {r.location
                      ? `${r.location.country} ${r.location.city}`
                      : "未定位 / 内网"}
                  </td>
                  <td>
                    {r.route || "身份验证"}
                    {r.method && <small> · {r.method}</small>}
                  </td>
                  <td>{r.status || "—"}</td>
                  <td>
                    <Button type="text" onClick={() => setSelected(r)}>
                      查看详情
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!records.length && (
          <p className="security-empty">
            {busy ? "正在读取记录…" : "当前筛选下暂无记录。"}
          </p>
        )}
        {records.length > 50 && (
          <p className="muted">
            正在浏览更早记录，自动刷新已暂停，避免打断阅读。点击“刷新记录”返回最新记录。
          </p>
        )}
        {selected && (
          <div
            className="security-record-detail"
            role="region"
            aria-label="事件详情"
          >
            <div className="section-heading">
              <h3>事件 #{selected.id}</h3>
              <Button type="text" onClick={() => setSelected(null)}>
                关闭详情
              </Button>
            </div>
            <dl>
              <dt>事件</dt>
              <dd>{names[selected.kind] || selected.kind}</dd>
              <dt>来源 IP</dt>
              <dd>{selected.ip}</dd>
              <dt>发生时间</dt>
              <dd>
                {clock(selected.at)} · UTC{" "}
                {new Date(selected.at * 1000).toISOString()}
              </dd>
              <dt>请求</dt>
              <dd>
                {selected.method || "未记录 HTTP 方法"} ·{" "}
                {selected.route || "身份验证"} ·{" "}
                {selected.status || "无 HTTP 状态"}
              </dd>
            </dl>
            <p className="muted">
              记录不包含密码、请求正文或 URL 查询参数。安全信号不代表入侵成功。
            </p>
          </div>
        )}
        {cursor > 0 && (
          <Button disabled={busy} onClick={() => load(cursor)}>
            加载更早记录
          </Button>
        )}
      </Card>
      <Card>
        <h2>当前登录封禁 · {data?.bans?.length || 0} 个</h2>
        <p className="muted">
          全站当前状态，不受上方筛选影响；最多列出 100
          个。点击来源查看相关记录。
        </p>
        {data?.bans?.length ? (
          data.bans.map((b) => (
            <p key={b.ip}>
              <Button
                type="text"
                onClick={() => {
                  setIP(b.ip);
                  setDraft(b.ip);
                }}
              >
                {b.ip}
              </Button>{" "}
              · 截止 {clock(b.expires)}
            </p>
          ))
        ) : (
          <p className="muted">暂无生效的登录封禁。</p>
        )}
      </Card>
      <p className="muted">
        访问采集启用：{clock(data?.meta?.startedAt)} · 最近同步：
        {clock(data?.meta?.collectorAt)}。入口记录约每分钟同步；保留最近 30
        天，最多 20 万条。密码失败只保存时间、IP
        和验证结果。已导入可用的旧认证日志，启用前未采集的访问无法补回。扫描与来源校验拒绝是安全信号，不等于已成功入侵。
      </p>
    </div>
  );
}
