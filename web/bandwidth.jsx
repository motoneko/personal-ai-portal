import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Input, Progress, Tag, Title } from "animal-island-ui";
import "./bandwidth.css";

const number = (value) =>
  Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
const capacity = (mbps) =>
  mbps > 0
    ? mbps >= 1000
      ? `${number(mbps / 1000)} Gbps`
      : `${number(mbps)} Mbps`
    : "未设置";
const percent = (value) =>
  value > 0 && value < 0.01 ? "<0.01%" : `${value.toFixed(2)}%`;
const byteRate = (bps) => {
  const units = ["B/s", "KiB/s", "MiB/s", "GiB/s"];
  let index = 0;
  while (bps >= 1024 && index < units.length - 1) {
    bps /= 1024;
    index++;
  }
  return `${number(bps)} ${units[index]}`;
};

function TrafficChart({ history }) {
  const values = history || [];
  const maximum =
    Math.max(
      0.01,
      ...values
        .flatMap((p) => [p.downloadBps, p.uploadBps])
        .map((v) => (v * 8) / 1e6),
    ) * 1.1;
  const end = values.length ? Date.parse(values.at(-1).time) : Date.now();
  const points = (key) =>
    values
      .map((point) => {
        const x =
          8 +
          Math.max(
            0,
            Math.min(1, (Date.parse(point.time) - end + 300000) / 300000),
          ) *
            784;
        const y = 164 - Math.min(1, (point[key] * 8) / 1e6 / maximum) * 152;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
  return (
    <div className="bandwidth-chart">
      <div className="bandwidth-chart-labels">
        <span>最近 5 分钟 · Mbps</span>
        <span>纵轴上限 {number(maximum)} Mbps</span>
      </div>
      <svg
        viewBox="0 0 800 176"
        preserveAspectRatio="none"
        role="img"
        aria-label="最近五分钟服务器上下行速率趋势"
      >
        {[12, 88, 164].map((y) => (
          <line
            key={y}
            x1="8"
            x2="792"
            y1={y}
            y2={y}
            className="bandwidth-grid-line"
          />
        ))}
        <polyline
          points={points("downloadBps")}
          className="bandwidth-line bandwidth-down"
        />
        <polyline
          points={points("uploadBps")}
          className="bandwidth-line bandwidth-up"
        />
      </svg>
      {values.length < 2 && (
        <p className="bandwidth-chart-empty">正在积累流量趋势…</p>
      )}
      <div className="bandwidth-chart-labels">
        <span>5 分钟前</span>
        <span className="bandwidth-legend">
          <i className="bandwidth-down" />
          下行
          <i className="bandwidth-up" />
          上行
        </span>
        <span>现在</span>
      </div>
    </div>
  );
}

function Direction({ name, value, limit, baseline, isBurst, color }) {
  const mbps = value == null ? null : (value * 8) / 1e6;
  const usage = mbps == null || !(limit > 0) ? null : (mbps / limit) * 100;
  return (
    <div className="bandwidth-direction" data-direction={name}>
      <Tag color={color}>
        {name === "download"
          ? "↓ 实时下行 · 服务器接收"
          : "↑ 实时上行 · 服务器发送"}
      </Tag>
      <div className="bandwidth-rate">
        <strong>{mbps == null ? "—" : number(mbps)}</strong>
        <span>Mbps</span>
      </div>
      <p className="bandwidth-byte-rate">
        {value == null ? "等待有效采样" : byteRate(value)}
      </p>
      <div className="bandwidth-capacity">
        <span>{isBurst ? "最高突发" : "带宽上限"}</span>
        <strong>{capacity(limit)}</strong>
      </div>
      <div className="bandwidth-usage">
        <span>占{isBurst ? "突发" : "配置"}上限</span>
        <strong data-testid={`${name}-usage`}>
          {usage == null ? "—" : percent(usage)}
        </strong>
      </div>
      <Progress
        percent={usage == null ? 0 : Math.min(100, usage)}
        duration={0}
        color={name === "download" ? "#168a80" : "#c5772c"}
        infoFormat={() => (usage == null ? "暂无可用比例" : percent(usage))}
        showInfo={false}
        aria-label={`${name === "download" ? "下行" : "上行"}占用比例`}
      />
      {!(limit > 0) ? (
        <p className="bandwidth-hint">设置上限后显示占用比例</p>
      ) : usage > 100 ? (
        <p className="bandwidth-hint">当前速率超过所设上限，请核对配置。</p>
      ) : null}
      {baseline > 0 && (
        <p className="bandwidth-hint">
          基准 {capacity(baseline)} · 占基准{" "}
          {mbps == null ? "—" : percent((mbps / baseline) * 100)}
        </p>
      )}
    </div>
  );
}

export default function Bandwidth({ api }) {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const [editing, setEditing] = useState(false),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState("");
  const [download, setDownload] = useState(""),
    [upload, setUpload] = useState("");
  const revision = useRef(0),
    alive = useRef(true),
    activeSave = useRef(false);
  useEffect(() => {
    let closed = false,
      timer,
      pending = false,
      controller;
    alive.current = true;
    async function poll() {
      if (closed || document.hidden || pending) return;
      pending = true;
      controller = new AbortController();
      const serial = revision.current;
      try {
        const value = await api("status/network", {
          signal: controller.signal,
        });
        if (!closed && serial === revision.current) {
          setData(value);
          setError("");
        }
      } catch (e) {
        if (!closed && e.name !== "AbortError")
          setError("网络指标连接中断，正在重试…");
      } finally {
        pending = false;
        if (!closed && !document.hidden) timer = setTimeout(poll, 2000);
      }
    }
    function visibility() {
      clearTimeout(timer);
      if (document.hidden) controller?.abort();
      else poll();
    }
    poll();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      closed = true;
      alive.current = false;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [api]);

  function edit() {
    setDownload(String(data?.limits.downloadMbps || ""));
    setUpload(String(data?.limits.uploadMbps || ""));
    setSaveError("");
    setEditing(true);
  }
  async function save(event, restore = false) {
    event.preventDefault();
    if (activeSave.current) return;
    const limits = {
      downloadMbps: Number(download),
      uploadMbps: Number(upload),
    };
    if (
      !restore &&
      Object.values(limits).some(
        (n) => !Number.isFinite(n) || n < 0 || n > 1000000,
      )
    ) {
      setSaveError("请填写 0–1000000 Mbps 的数字。");
      return;
    }
    activeSave.current = true;
    setSaving(true);
    setSaveError("");
    revision.current++;
    try {
      const result = await api("status/network", {
        method: restore ? "DELETE" : "PUT",
        body: restore ? {} : limits,
      });
      revision.current++;
      if (alive.current) {
        setData(result);
        setError("");
        setEditing(false);
      }
    } catch (e) {
      if (alive.current) setSaveError(e.message);
    } finally {
      activeSave.current = false;
      if (alive.current) setSaving(false);
    }
  }
  const current = !error && data?.state === "ready" ? data.current : null;
  const label = error
    ? "连接中断"
    : data?.state === "ready"
      ? "实时采集中"
      : data?.state === "unavailable"
        ? "暂未采集"
        : "采样中";
  return (
    <section className="bandwidth-section" aria-label="服务器带宽">
      <Card className="bandwidth-card">
        <div className="bandwidth-heading">
          <div>
            <Title size="small" color="app-teal" variant="tab">
              服务器带宽
            </Title>
            <p className="muted">主网卡实际流量 · 每 2 秒更新 · 非主动测速</p>
          </div>
          <div className="bandwidth-actions">
            <Tag color={current ? "app-green" : "app-yellow"}>{label}</Tag>
            <Button size="middle" onClick={edit} disabled={saving || !data}>
              设置带宽上限
            </Button>
          </div>
        </div>
        {editing && (
          <form className="bandwidth-settings" onSubmit={save}>
            <div className="bandwidth-fields">
              <label>
                下行上限（Mbps）
                <Input
                  aria-label="下行上限（Mbps）"
                  type="number"
                  min="0"
                  max="1000000"
                  step="any"
                  value={download}
                  onChange={(e) => setDownload(e.target.value)}
                  disabled={saving}
                  placeholder="按套餐填写"
                />
              </label>
              <label>
                上行上限（Mbps）
                <Input
                  aria-label="上行上限（Mbps）"
                  type="number"
                  min="0"
                  max="1000000"
                  step="any"
                  value={upload}
                  onChange={(e) => setUpload(e.target.value)}
                  disabled={saving}
                  placeholder="按套餐填写"
                />
              </label>
            </div>
            <p className="muted">
              按实际套餐填写；1 Gbps = 1000 Mbps，留空或 0
              表示未设置。此设置只用于计算占用比例，不会改变服务器限速。
            </p>
            {saveError && (
              <p role="alert" className="error-text">
                {saveError}
              </p>
            )}
            <div className="bandwidth-actions">
              <Button
                size="middle"
                htmlType="submit"
                loading={saving}
                disabled={saving}
              >
                保存上限
              </Button>
              <Button
                size="middle"
                onClick={() => setEditing(false)}
                disabled={saving}
              >
                取消
              </Button>
              {data?.profile && (
                <Button
                  size="middle"
                  onClick={(e) => save(e, true)}
                  disabled={saving}
                >
                  恢复实例规格
                </Button>
              )}
            </div>
          </form>
        )}
        <div className="bandwidth-directions">
          <Direction
            name="download"
            value={current?.downloadBps}
            limit={data?.limits.downloadMbps}
            baseline={data?.profile?.baselineMbps}
            isBurst={data?.limitSource === "profile"}
            color="app-teal"
          />
          <Direction
            name="upload"
            value={current?.uploadBps}
            limit={data?.limits.uploadMbps}
            baseline={data?.profile?.baselineMbps}
            isBurst={data?.limitSource === "profile"}
            color="app-orange"
          />
        </div>
        {(error || data?.message) && (
          <p role="status" className="bandwidth-notice">
            {error || data.message}
          </p>
        )}
        <TrafficChart history={data?.history} />
        <div className="bandwidth-footnote">
          <p>
            这里显示服务器实际收发流量，不是单个节点的测速结果；无法据此判断本地到
            Cloudflare 或直连线路的可用带宽。
          </p>
          <p>
            网卡：{data?.interfaces?.join("、") || "等待采集"}
            {data?.current?.time
              ? ` · 最近采样：${new Date(data.current.time).toLocaleTimeString("zh-CN", { hour12: false })}`
              : ""}
            。上下行分别计算占用比例，包含主网卡上的 IPv4 /
            IPv6、公网与私网流量，以及网站和代理等服务。
          </p>
          {data?.profile && (
            <p>
              {data.profile.name} 官方规格：基准{" "}
              {capacity(data.profile.baselineMbps)}，最高突发{" "}
              {capacity(data.profile.burstMbps)}
              。突发能力取决于网络积分和网络状况，不代表持续可用带宽。
              <a href={data.profile.url} target="_blank" rel="noreferrer">
                查看规格
              </a>
            </p>
          )}
        </div>
      </Card>
    </section>
  );
}
