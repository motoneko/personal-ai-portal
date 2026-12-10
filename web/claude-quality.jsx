import React from "react";
export function ConnectionQuality({ value }) {
  const live = value.phase === "connected";
  const label =
    {
      connected: "已连接",
      connecting: "连接中",
      reconnecting: "重连中",
      blocked: "连接受限",
      ended: "已结束",
    }[value.phase] || "未连接";
  const latency =
    live && value.latency !== null ? `${Math.round(value.latency)} ms` : "--";
  const loss = value.loss === null ? "--" : `${value.loss.toFixed(1)}%`;
  let level =
    !live || value.latency === null
      ? 0
      : value.latency <= 150
        ? 4
        : value.latency <= 400
          ? 3
          : value.latency <= 1000
            ? 2
            : 1;
  if (value.loss >= 20) level = Math.min(level, 1);
  else if (value.loss >= 5) level = Math.min(level, 2);
  return (
    <div
      className="claude-quality"
      data-level={level}
      data-samples={value.samples}
      aria-label={`终端连接：${label}，延迟 ${latency}，心跳丢包率 ${loss}`}
      title={`浏览器到栖站 Claude 执行器的应用层心跳往返延迟。丢包率为最近 ${value.samples}/20 次心跳的超时或断连比例（15 秒超时），并非 TCP/IP 丢包率；后台暂停不计入。`}
    >
      <span className="claude-signal" aria-hidden="true">
        {[1, 2, 3, 4].map((n) => (
          <i
            key={n}
            className={n <= level ? "is-lit" : ""}
            style={{ height: 3 + n * 3 }}
          />
        ))}
      </span>
      <span>{label}</span>
      <span>延迟 {latency}</span>
      <span>丢包 {loss}</span>
    </div>
  );
}
