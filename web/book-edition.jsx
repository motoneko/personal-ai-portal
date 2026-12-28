import React from "react";
import {
  BookOpenIcon,
  CheckIcon,
  ExternalLinkIcon,
  LeafIcon,
  PlusIcon,
  RefreshIcon,
} from "naive-icons";
import {
  expired,
  isActive,
  language,
  size,
  tooBig,
} from "./book-finder-data.js";

// Procedural jackets avoid sending the user's IP or query history to image hosts.
const palette = [
  ["#245e52", "#f9df9d", "#ec976e"],
  ["#b05537", "#ffe2a1", "#ffeab3"],
  ["#385e8b", "#f9e9c2", "#93c9c1"],
  ["#735475", "#ffe2ac", "#efa78b"],
  ["#edd3a1", "#62432c", "#b64c30"],
  ["#526a39", "#fce6b3", "#edab70"],
  ["#a35862", "#fff0c9", "#e9b89a"],
  ["#35515a", "#f7d795", "#f3a586"],
];
function Jacket({ book: b, hero = false }) {
  const [cloth, gilt, accent] =
    palette[(parseInt(b.key.slice(-4), 16) || 0) % palette.length];
  const sprig = (
    <>
      <path d="M0 0Q16-18 32-15" fill="none" stroke={gilt} />
      <g fill={gilt}>
        <ellipse cx="9" cy="-11" rx="2.4" ry="5" />
        <ellipse
          cx="15"
          cy="-6"
          rx="5"
          ry="2.3"
          transform="rotate(-18 15 -6)"
        />
        <ellipse
          cx="20"
          cy="-16"
          rx="2"
          ry="4"
          transform="rotate(-23 20 -16)"
        />
        <ellipse cx="26" cy="-11" rx="5" ry="2" transform="rotate(15 26 -11)" />
      </g>
      <g fill={accent}>
        <circle cx="3" cy="-8" r="2.5" />
        <circle cx="14" cy="-17" r="2" />
        <circle cx="24" cy="-21" r="1.7" />
      </g>
    </>
  );
  const trim = (
    <>
      <g transform="translate(38 37)">{sprig}</g>
      <g transform="translate(68 37) scale(-1 1)">{sprig}</g>
      <g transform="translate(53 21)">
        {Array.from({ length: 8 }, (_, i) => (
          <ellipse
            key={i}
            cy="-4"
            rx="1.7"
            ry="3.7"
            transform={"rotate(" + i * 45 + ")"}
            fill={accent}
          />
        ))}
        <circle r="2.6" fill={gilt} />
      </g>
    </>
  );
  return (
    <span
      aria-hidden="true"
      className={"cover" + (hero ? " hero" : "")}
      style={{ "--cloth": cloth, "--gilt": gilt }}
    >
      <svg viewBox="0 0 100 143">
        <g stroke={gilt} fill="none" opacity=".85">
          <rect x="12" y="6" width="82" height="131" rx="3" />
          <rect x="14" y="8" width="78" height="127" rx="2" strokeWidth=".5" />
          <path d="M32 84h16m10 0h16M50 84l3-3 3 3-3 3Z" />
        </g>
        {trim}
        <g transform="translate(0 145) scale(1 -1)">{trim}</g>
      </svg>
      <strong className={b.title.length > 6 ? "en" : ""}>{b.title}</strong>
      <i>{b.author}</i>
    </span>
  );
}
function Tag({ format }) {
  return <span className={"tag " + format}>{format.toUpperCase()}</span>;
}

export function Edition({ book: b, detail = false, ui }) {
  const own = ui.owned(b),
    job = ui.jobs.get(b.key),
    pending = isActive(job),
    retry = job?.state === "failed" && !own,
    stale =
      expired(b) ||
      (retry && job.refresh && b.expiresAt === job.book.expiresAt);
  const unavailable = tooBig(b) && !own;
  const name = own
    ? "打开阅读"
    : unavailable
      ? "文件过大"
      : pending
        ? job.state === "running"
          ? "添加中"
          : "排队中"
        : stale
          ? "刷新书目"
          : retry
            ? "重试"
            : "加入书架";
  const Icon = own ? BookOpenIcon : retry || stale ? RefreshIcon : PlusIcon;
  const action = (
    <button
      className={detail ? "primary" : "action" + (own ? " owned" : "")}
      aria-label={detail ? "当前版本 · " + name : name}
      disabled={!own && (pending || unavailable || ui.sending)}
      onClick={() => (own ? ui.read(b.key) : ui.add(b, stale))}
    >
      {!pending && !unavailable && <Icon size={17} />}
      {detail
        ? name
        : own
          ? "阅读"
          : name === "加入书架"
            ? "入架"
            : name === "刷新书目"
              ? "刷新"
              : name}
    </button>
  );
  const warning = retry ? (
    <div className="error" role="alert">
      {job.message}
    </div>
  ) : null;
  if (detail)
    return (
      <div className="sheet">
        <Jacket book={b} hero />
        <h2>{b.title}</h2>
        {b.author && <p>{b.author}</p>}
        <dl>
          {[
            ["语言", language(b.language)],
            ["格式", <Tag format={b.format} />],
            ["译者", b.translator],
            ["出版社", b.publisher],
            ["出版年份", b.year],
            ["文件大小", size(b)],
          ].map(([label, value]) =>
            value ? (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
        {action}
        {warning}
        <div className="statusline">
          {own ? (
            <>
              <CheckIcon size={16} />
              {own.archived ? "已归档，可直接阅读" : "已在书架"}
            </>
          ) : unavailable ? (
            "超过站内导入大小限制"
          ) : b.format === "pdf" ? (
            "固定版式 · 有文字层时可听书"
          ) : b.format === "cbz" ? (
            "漫画图集 · 不支持听书"
          ) : (
            <>
              <LeafIcon size={16} />
              可调字号 · 支持听书
            </>
          )}
        </div>
        {b.description && <p className="description">{b.description}</p>}
        <a
          className="outside"
          target="_blank"
          rel="noopener noreferrer"
          href={b.link}
        >
          查看来源站书目 <ExternalLinkIcon size={15} />
        </a>
      </div>
    );
  return (
    <article>
      <div className={"result" + (ui.selected === b.key ? " selected" : "")}>
        {ui.batch && (
          <input
            type="checkbox"
            aria-label={"选择 " + b.title}
            disabled={!!own || pending || unavailable}
            checked={ui.checked.has(b.key)}
            onChange={() => ui.toggle(b.key)}
          />
        )}
        <button
          className="hit"
          onClick={() => ui.pick(b)}
          aria-pressed={ui.selected === b.key}
        >
          <Jacket book={b} />
          <span className="data">
            <b>{b.title}</b>
            <small>
              {[b.author, b.translator && b.translator + " 译", b.publisher]
                .filter(Boolean)
                .join(" · ") || "作者未提供"}
            </small>
            <span className="row facts">
              <Tag format={b.format} />
              {[language(b.language), b.year].filter(Boolean).join(" · ")}
              {size(b) && <span className="size"> · {size(b)}</span>}
            </span>
          </span>
        </button>
        {!ui.batch && action}
      </div>
      {warning}
    </article>
  );
}
