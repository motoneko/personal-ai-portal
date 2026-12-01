import React, { useState, useEffect, useRef } from "react";
import { Button, Card, Input, Select, Tag } from "animal-island-ui";
import L from "leaflet";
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
    [cursor, setCursor] = useState(0);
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
      const d = await api(
        `security?hours=${hours}&kind=${kind}&ip=${encodeURIComponent(ip)}&before=${before}`,
      );
      if (!alive.current || seq !== sequence.current) return;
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
    load();
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, 60000);
    return () => {
      clearInterval(timer);
      sequence.current++;
    };
  }, [hours, kind, ip]);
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
      <div className="security-filters">
        <Select
          aria-label="记录时间范围"
          value={hours}
          onChange={setHours}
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
          options={[
            { key: "all", label: "全部记录" },
            { key: "visit", label: "页面访问" },
            { key: "rejected", label: "HTTP 请求失败" },
            { key: "login", label: "登录与验证" },
            { key: "login_failed", label: "密码验证失败" },
            { key: "attack", label: "疑似扫描与安全事件" },
          ]}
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
      {error && (
        <p role="alert" className="security-error">
          {error}
        </p>
      )}
      <div className="security-stats">
        {[
          ["页面访问", s.visits],
          ["来源 IP", s.ips],
          ["密码失败", s.failed],
          ["安全事件", s.suspected],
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
          <h2>事件记录</h2>
          <span className="muted">筛选范围内 {s.total || 0} 条</span>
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
        {cursor > 0 && (
          <Button disabled={busy} onClick={() => load(cursor)}>
            加载更早记录
          </Button>
        )}
      </Card>
      <Card>
        <h2>当前登录封禁</h2>
        {data?.bans?.length ? (
          data.bans.map((b) => (
            <p key={b.ip}>
              {b.ip} · 截止 {clock(b.expires)}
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
