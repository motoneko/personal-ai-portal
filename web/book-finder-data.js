import { useEffect, useRef, useState, useCallback } from "react";

export const isActive = (j) => j?.state === "running" || j?.state === "waiting";
export const expired = (b) => !!b?.expiresAt && b.expiresAt <= Date.now();
export const distinct = (rows) =>
  Array.from(new Map(rows.map((b) => [b.key, b])).values());
const normalize = (s) =>
  (s || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{Z}\s]/gu, "");
export function sameBook(a, b) {
  if (!a || a.id === b.key || a.kind === "comic" || !a.author || !b.author)
    return false;
  const trim = (t) => normalize(t.replace(/[（(【\[].*?[）)】\]]/g, ""));
  return (
    !!trim(a.title) &&
    trim(a.title) === trim(b.title) &&
    normalize(a.author) === normalize(b.author)
  );
}
export function language(name) {
  if (!name) return "未知语言";
  return (
    {
      chinese: "中文",
      zh: "中文",
      "zh-cn": "简体中文",
      english: "英文",
      en: "英文",
      japanese: "日文",
      french: "法文",
      german: "德文",
      korean: "韩文",
      spanish: "西班牙文",
    }[name.toLowerCase()] || name
  );
}
export function size(b) {
  if (!b.bytes) return b.size || "";
  return b.bytes < 1048576
    ? Math.ceil(b.bytes / 1024) + " KB"
    : Number((b.bytes / 1048576).toFixed(1)) + " MB";
}
export const tooBig = (b) =>
  b.bytes > (["txt", "md"].includes(b.format) ? 8 : 80) * 1048576;
export const defaults = {
  language: "",
  format: "",
  newOnly: false,
  year: "",
  size: "",
  sort: "",
};
export const preferences = {
  "": "原始顺序",
  smart: "设备推荐",
  mobile: "手机阅读",
  tablet: "平板阅读",
  listen: "听书优先",
  study: "双语学习",
  bytes: "文件较小",
  year: "出版较新",
};
function rank(b, sort) {
  const text = ["epub", "txt", "md"].includes(b.format);
  switch (sort) {
    case "mobile":
      return b.format === "epub" ? 3 : text ? 2 : 1;
    case "tablet":
      return b.format === "pdf" ? 3 : b.format === "epub" ? 2 : 1;
    case "listen":
      return text ? 3 : b.format === "pdf" ? 1 : 0;
    case "study":
      return /双语|中英|对照|bilingual|chinese.*english|english.*chinese/i.test(
        b.title + " " + b.language,
      )
        ? 3
        : language(b.language) === "英文"
          ? 2
          : 0;
    case "year":
      return b.year || 0;
    case "bytes":
      return -(b.bytes || Number.MAX_SAFE_INTEGER);
    default:
      return 0;
  }
}
export function filterBooks(rows, f, owned) {
  const result = rows.filter(
    (b) =>
      (!f.language || language(b.language) === f.language) &&
      (!f.format || f.format === b.format) &&
      (!f.newOnly || !owned(b)) &&
      (!f.year || String(b.year) === f.year) &&
      (!f.size || (b.bytes > 0 && b.bytes <= Number(f.size) * 1048576)),
  );
  if (!f.sort) return result;
  const preference =
    f.sort === "smart"
      ? matchMedia("(min-width: 700px) and (pointer:coarse)").matches
        ? "tablet"
        : "mobile"
      : f.sort;
  return result.sort((a, b) => rank(b, preference) - rank(a, preference));
}

// Queuing is a single submission. A lost response is reconciled with GET only.
export function useBookQueue(api, refresh, setCount, screen) {
  const [jobs, setJobs] = useState([]),
    [error, showError] = useState(""),
    [sending, setSending] = useState(false);
  const [attempt, retry] = useState(0);
  const serial = useRef(0),
    mutating = useRef(false),
    known = useRef(new Map());
  const sync = useCallback(
    async (body) => {
      if (mutating.current) return false;
      const n = ++serial.current;
      if (body) {
        mutating.current = true;
        setSending(true);
      }
      try {
        const rows = await api(
          "books/queue",
          body ? { method: "POST", body } : undefined,
        );
        if (n !== serial.current) return false;
        if (
          rows.some(
            (j) =>
              j.state === "done" && known.current.get(j.book.key) !== "done",
          )
        )
          refresh();
        known.current = new Map(rows.map((j) => [j.book.key, j.state]));
        setCount(rows.filter(isActive).length);
        setJobs(rows);
        showError("");
        return true;
      } catch (e) {
        if (n === serial.current) {
          showError(e.message);
          if (!body) retry(n);
        }
        return false;
      } finally {
        if (body) {
          mutating.current = false;
          setSending(false);
        }
      }
    },
    [api, refresh, setCount],
  );
  useEffect(() => {
    sync();
  }, [sync, screen]);
  const running = jobs.some(isActive);
  useEffect(() => {
    if (!running) return;
    const id = setTimeout(() => sync(), error ? 3500 : 1200);
    return () => clearTimeout(id);
  }, [sync, jobs, running, error, sending, attempt]);
  return { jobs, error, sync, sending };
}
