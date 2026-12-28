import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CheckIcon,
  SunIcon,
  MoonIcon,
  DownloadIcon,
} from "naive-icons";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { classics } from "./book-texts.js";
import "./book-reader.css";

function splitText(bytes) {
  let s;
  try {
    s = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    s = new TextDecoder("gb18030").decode(bytes);
  }
  const parts = [];
  let p = 0;
  while (p < s.length) {
    let end = Math.min(s.length, p + 5200);
    if (end < s.length) {
      const br = s.lastIndexOf("\n", end);
      if (br > p + 2000) end = br + 1;
      else if (/[\uD800-\uDBFF]/.test(s[end - 1])) end--;
    }
    parts.push(s.slice(p, end));
    p = end;
  }
  return parts;
}
const tags =
  "p div section br h1 h2 h3 h4 h5 h6 ul ol li table thead tbody tr th td em strong i b pre code blockquote hr sub sup ruby rt".split(
    " ",
  );
function clean(markup, epub = false) {
  return DOMPurify.sanitize(markup, {
    ALLOWED_TAGS: epub ? [...tags, "img"] : tags,
    ALLOWED_ATTR: epub ? ["src", "alt", "loading"] : [],
    ALLOW_DATA_ATTR: false,
  });
}

function PDFPage({ pdf, page, ready, fail }) {
  const canvas = useRef();
  useEffect(() => {
    let active = true,
      render;
    (async () => {
      const p = await pdf.getPage(page);
      if (!active) return;
      const el = canvas.current;
      const vp = p.getViewport({ scale: 1 });
      const scale = Math.min(
        3,
        Math.max(900, el.clientWidth * window.devicePixelRatio) / vp.width,
        Math.sqrt(4800000 / (vp.width * vp.height)),
      );
      const viewport = p.getViewport({ scale });
      el.width = viewport.width;
      el.height = viewport.height;
      render = p.render({ canvas: el, viewport });
      await render.promise;
      if (active) {
        ready();
        for (let i = 1; i <= 2 && page + i <= pdf.numPages; i++)
          pdf.getPage(page + i).catch(() => {});
      }
    })().catch(() => {
      if (active) fail("这一页暂时无法绘制");
    });
    return () => {
      active = false;
      render?.cancel();
    };
  }, [pdf, page]);
  return <canvas ref={canvas} aria-label={"第 " + page + " 页"} />;
}

export default function Reader({ book: b, api, close }) {
  const base = "/portal-api/books/" + b.id;
  const [page, setPage] = useState(b.page),
    [total, setTotal] = useState(b.total),
    [text, setText] = useState(null),
    [pdf, setPDF] = useState(null);
  const [err, error] = useState(""),
    [sync, syncError] = useState(false),
    [ready, show] = useState(0);
  const [font, size] = useState(
    () => Number(localStorage.getItem("books.font")) || 20,
  );
  const [night, dark] = useState(
    () => document.documentElement.dataset.portalTheme === "dark",
  );
  const box = useRef(),
    scroller = useRef(),
    start = useRef(),
    pending = useRef(),
    timer = useRef(),
    saved = useRef(b.fraction);
  const writes = useRef(Promise.resolve()),
    txt = useRef([]),
    cache = useRef(new Map());
  const classic = classics[b.id],
    picture = b.kind === "pdf" || b.kind === "cbz";
  const prev = page > 1,
    next = page < total;
  const markReady = () => show(page);
  function flush() {
    clearTimeout(timer.current);
    const pos = pending.current;
    if (!pos) return;
    pending.current = null;
    writes.current = writes.current
      .then(() =>
        api("books/" + b.id + "/progress", {
          method: "POST",
          body: pos,
          keepalive: true,
        }),
      )
      .then(() => syncError(false))
      .catch(() => syncError(true));
  }
  function record(fraction) {
    saved.current = fraction;
    pending.current = { page, total, fraction };
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 320);
  }
  function jump(n) {
    if (n < 1 || n > total || page === n) return;
    flush();
    saved.current = 0;
    show(0);
    error("");
    setText(null);
    setPage(n);
  }
  function leave() {
    flush();
    Promise.race([
      writes.current,
      new Promise((resolve) => setTimeout(resolve, 1200)),
    ]).then(close);
  }
  function finish() {
    record(1);
    leave();
  }
  useLayoutEffect(() => {
    const d = box.current;
    const check = () => {
      if (document.documentElement.hasAttribute("data-session-pending"))
        d.close();
      else if (!d.open) d.showModal();
    };
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      attributeFilter: ["data-session-pending"],
    });
    check();
    const hide = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", flush);
    return () => {
      flush();
      observer.disconnect();
      d.close();
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  useEffect(() => {
    let alive = true,
      task;
    const abort = new AbortController();
    (async () => {
      if (classic) {
        setTotal(classic.length);
        return;
      }
      if (b.kind === "pdf") {
        const moduleURL = "/portal-assets/book-pdf.js";
        const lib = await import(moduleURL);
        if (!alive) return;
        lib.GlobalWorkerOptions.workerSrc = "/portal-assets/book-pdf.worker.js";
        task = lib.getDocument({
          url: base + "/file",
          isEvalSupported: false,
          useWasm: false,
          cMapUrl: "/portal-assets/book-cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/portal-assets/book-standard_fonts/",
        });
        const doc = await task.promise;
        if (alive) {
          setTotal(doc.numPages);
          setPDF(doc);
        }
      } else if (b.kind === "txt" || b.kind === "md") {
        const r = await fetch(base + "/file", { signal: abort.signal });
        if (!r.ok) throw new Error();
        const data = await r.arrayBuffer();
        if (alive) {
          txt.current = splitText(data);
          setTotal(txt.current.length);
          markReady();
        }
      }
    })().catch(() => {
      if (alive) error("打开失败，请检查文件是否完整或加密。");
    });
    return () => {
      alive = false;
      abort.abort();
      task?.destroy();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    if (b.kind === "epub") {
      const get = (n) => {
        if (!cache.current.has(n))
          cache.current.set(
            n,
            api("books/" + b.id + "/page/" + n)
              .then((r) => clean(r.html, true))
              .catch((e) => {
                cache.current.delete(n);
                throw e;
              }),
          );
        return cache.current.get(n);
      };
      for (const key of cache.current.keys())
        if (Math.abs(key - page) > 2) cache.current.delete(key);
      get(page)
        .then((v) => {
          if (alive) {
            setText(v);
            markReady();
          }
        })
        .catch(() => {
          if (alive) error("本章读取失败");
        });
      if (next) get(page + 1).catch(() => {});
    } else if (classic || txt.current.length) markReady();
    return () => {
      alive = false;
    };
  }, [page]);
  useLayoutEffect(() => {
    if (ready !== page || !total) return;
    const el = scroller.current;
    el.scrollTop = saved.current * (el.scrollHeight - el.clientHeight);
    record(saved.current);
  }, [ready, total, page]);
  useEffect(() => {
    const key = (e) => {
      if (e.target.matches("input") || e.altKey || e.metaKey || e.ctrlKey)
        return;
      if (e.key === "ArrowLeft") jump(page - 1);
      if (e.key === "ArrowRight") jump(page + 1);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function scale(delta) {
    const n = Math.max(15, Math.min(32, font + delta));
    size(n);
    localStorage.setItem("books.font", String(n));
  }
  const entry = classic?.[page - 1];
  const raw = txt.current[page - 1] || "";
  const html = b.kind === "md" ? clean(marked.parse(raw)) : text;
  return (
    <dialog
      ref={box}
      className={"bk-reader" + (night ? " night" : "")}
      aria-label="电子书阅读器"
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <div className="bk-bar">
        <button aria-label="返回书架" onClick={leave}>
          <ArrowLeftIcon size={23} />
        </button>
        <strong>{b.title}</strong>
        {!picture && (
          <>
            <button aria-label="减小字号" onClick={() => scale(-1)}>
              A−
            </button>
            <button aria-label="增大字号" onClick={() => scale(1)}>
              A+
            </button>
          </>
        )}
        {!classic && (
          <a
            aria-label="下载原文件"
            download={b.title + "." + b.kind}
            href={base + "/file"}
          >
            <DownloadIcon size={19} />
          </a>
        )}
        <button aria-label="切换阅读配色" onClick={() => dark((x) => !x)}>
          {night ? <SunIcon size={20} /> : <MoonIcon size={20} />}
        </button>
      </div>
      <div
        ref={scroller}
        className="bk-scroll"
        onScroll={(e) => {
          const el = e.currentTarget,
            range = el.scrollHeight - el.clientHeight;
          if (page === ready && range > 0 && el.clientHeight > 0)
            record(Math.max(0, Math.min(1, el.scrollTop / range)));
        }}
        onTouchStart={(e) => {
          start.current = e.touches.length === 1 ? e.touches[0] : null;
        }}
        onTouchEnd={(e) => {
          const s = start.current,
            t = e.changedTouches[0];
          start.current = null;
          if (
            !s ||
            window.visualViewport?.scale > 1 ||
            window.getSelection()?.toString()
          )
            return;
          const dx = t.clientX - s.clientX;
          if (
            Math.abs(dx) > 60 &&
            Math.abs(dx) > 2 * Math.abs(t.clientY - s.clientY)
          )
            jump(page + (dx < 0 ? 1 : -1));
        }}
      >
        {err ? (
          <p className="bk-empty" role="alert">
            {err}
          </p>
        ) : (
          <>
            {ready !== page && (
              <div className="bk-loading" role="status">
                正在翻页…
              </div>
            )}
            {b.kind === "pdf" && pdf && (
              <PDFPage
                key={page}
                pdf={pdf}
                page={page}
                ready={markReady}
                fail={error}
              />
            )}
            {b.kind === "cbz" &&
              Array.from({ length: 5 }, (_, i) => page - 1 + i)
                .filter((n) => n > 0 && n <= total)
                .map((n) => (
                  <img
                    key={n}
                    src={base + "/page/" + n}
                    hidden={n !== page}
                    fetchPriority={n === page ? "high" : "low"}
                    loading="eager"
                    alt={"第 " + n + " 页"}
                    ref={(node) => {
                      if (
                        node &&
                        n === page &&
                        node.complete &&
                        ready !== page
                      ) {
                        if (node.naturalWidth) markReady();
                        else error("本页图片无法显示");
                      }
                    }}
                    onLoad={() => {
                      if (n === page) markReady();
                    }}
                    onError={() => {
                      if (n === page) error("本页图片无法显示");
                    }}
                  />
                ))}
            {!picture && (
              <article
                style={{ fontSize: font }}
                className={b.id === "poems" ? "bk-poem" : ""}
              >
                {entry ? (
                  <>
                    <h1>{entry[0]}</h1>
                    <small>{entry[1]}</small>
                    {entry[2].split("\n\n").map((par, i) => (
                      <p key={i}>{par}</p>
                    ))}
                  </>
                ) : html != null ? (
                  <div dangerouslySetInnerHTML={{ __html: html }} />
                ) : (
                  <div className="bk-plain">{raw}</div>
                )}
              </article>
            )}
          </>
        )}
      </div>
      <div className="bk-bar">
        <button
          aria-label="上一页"
          disabled={!prev}
          onClick={() => jump(page - 1)}
        >
          <ChevronLeftIcon size={23} />
        </button>
        <input
          aria-label="阅读进度"
          type="range"
          min={1}
          max={total || 1}
          value={page}
          disabled={total <= 1}
          onChange={(e) => jump(Number(e.target.value))}
        />
        <output>{total ? page + " / " + total : "…"}</output>
        {sync && <span role="alert">进度未保存</span>}
        {next ? (
          <button aria-label="下一页" onClick={() => jump(page + 1)}>
            <ChevronRightIcon size={23} />
          </button>
        ) : (
          <button
            className="bk-finish"
            disabled={ready !== page}
            onClick={finish}
          >
            <CheckIcon size={17} />
            读完
          </button>
        )}
      </div>
    </dialog>
  );
}
