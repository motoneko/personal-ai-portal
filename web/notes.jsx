import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Card, Input, Tag } from "animal-island-ui";
import { BookOpenIcon, RefreshIcon, LeafIcon, GlobeIcon } from "naive-icons";
import { renderNote } from "./note-markdown.js";
import NoteListening from "./note-listening.jsx";
import NoteChat from "./note-chat.jsx";
import NoteWindow from "./note-chat-window.jsx";
import NoteWebReader from "./note-web-reader.jsx";
import {
  useResumeNote,
  useReadingPosition,
  keepParagraph,
} from "./note-progress.js";
import ReaderSettings, {
  READER_DEFAULTS,
  useReaderSettings,
  readerStyle,
} from "./reader-settings.jsx";

function CodeCopy({ code }) {
  const [label, setLabel] = useState("复制代码");
  return (
    <Button
      size="small"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(code);
          setLabel("已复制");
        } catch {
          setLabel("复制失败，请手动选择");
        }
      }}
    >
      {label}
    </Button>
  );
}
async function drawDiagram(code, options) {
  const moduleURL = "/portal-assets/note-diagrams.js";
  const { renderDiagram } = await import(moduleURL);
  return renderDiagram(code, options);
}

function NoteDiagram({ code, dark, slot, allowQuote }) {
  const [ready, setReady] = useState(false);
  const [source, setSource] = useState(false);
  const [original, setOriginal] = useState(false);
  const [image, setImage] = useState("");
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!window.IntersectionObserver) {
      setReady(true);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setReady(true);
          observer.disconnect();
        }
      },
      { rootMargin: "480px 0px" },
    );
    observer.observe(slot);
    return () => observer.disconnect();
  }, [slot]);

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const { signal } = controller;
    drawDiagram(code, { dark, signal })
      .then(async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        if (!signal.aborted) {
          setImage(url);
          setError(false);
        }
      })
      .catch(() => {
        if (!signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [code, dark, ready]);

  return (
    <>
      <figcaption>
        <span>Mermaid</span>
        <span className="diagram-actions">
          {allowQuote && (
            <Button className="quote-diagram" size="small">
              引用图表
            </Button>
          )}
          {image && !error && !source && (
            <Button
              size="small"
              aria-pressed={original}
              onClick={() => setOriginal(!original)}
            >
              {original ? "适应宽度" : "原始大小"}
            </Button>
          )}
          {!error && (
            <Button
              size="small"
              aria-pressed={source}
              onClick={() => setSource(!source)}
            >
              {source ? "查看图表" : "查看源码"}
            </Button>
          )}
          <CodeCopy code={code} />
        </span>
      </figcaption>
      {error && (
        <p role="status">
          图表暂无法预览，请检查语法、大小或自定义配置。已显示源码。
        </p>
      )}
      {error || source ? (
        <pre tabIndex={0} aria-label="Mermaid 代码">
          <code>{code}</code>
        </pre>
      ) : image ? (
        <div
          className="note-diagram-scroll"
          data-original={original}
          tabIndex={0}
          role="region"
          aria-label="Mermaid 图表"
        >
          <img
            src={image}
            alt="Mermaid 图表预览"
            title={allowQuote ? "点击引用完整图表" : undefined}
          />
        </div>
      ) : (
        <div className="diagram-loading" aria-busy="true">
          {ready ? "正在绘制图表…" : "Mermaid 图表"}
        </div>
      )}
    </>
  );
}

function DiagramPreview({ code }) {
  const [image, setImage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="note-diagram">
      <Button
        size="small"
        disabled={busy}
        onClick={async () => {
          if (image) {
            setImage("");
            return;
          }
          setBusy(true);
          setError("");
          try {
            setImage(await drawDiagram(code));
          } catch {
            setError(
              "图表暂无法预览（语法、大小或自定义配置限制），可继续阅读源码。",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "正在绘制…" : image ? "收起图表" : "预览 Mermaid 图表"}
      </Button>
      {error && <p role="status">{error}</p>}
      {image && (
        <div className="note-diagram-scroll">
          <img src={image} alt="Mermaid 图表预览" />
        </div>
      )}
    </div>
  );
}
function subscribeTheme(refresh) {
  window.addEventListener("portal-theme-change", refresh);
  return () => window.removeEventListener("portal-theme-change", refresh);
}
const isDark = () => document.documentElement.dataset.portalTheme === "dark";

export function MarkdownNote({ rendered, theme, allowQuote = false }) {
  const dark = React.useSyncExternalStore(subscribeTheme, isDark);
  const diagramDark = theme === "night" || (theme === "island" && dark);
  const root = useRef(null);
  const [slots, setSlots] = useState([]);
  const [diagrams, setDiagrams] = useState([]);
  useEffect(() => {
    setSlots([...root.current.querySelectorAll("[data-code-slot]")]);
    setDiagrams([...root.current.querySelectorAll("[data-diagram-slot]")]);
    try {
      const id = decodeURIComponent(location.hash.slice(1));
      if (id)
        [...root.current.querySelectorAll("[id]")]
          .find((el) => el.id === id)
          ?.scrollIntoView();
    } catch {
      /* malformed fragment */
    }
  }, [rendered]);
  return (
    <>
      <div
        ref={root}
        className="markdown-note"
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
      {diagrams.map((slot) => {
        const index = slot.dataset.diagramSlot;
        const code = rendered.blocks[Number(index)]?.code || "";
        return createPortal(
          slot.tagName === "FIGURE" ? (
            <NoteDiagram
              code={code}
              dark={diagramDark}
              slot={slot}
              allowQuote={allowQuote}
            />
          ) : (
            <DiagramPreview code={code} />
          ),
          slot,
          "diagram-" + index,
        );
      })}
      {slots.map((slot) =>
        createPortal(
          <CodeCopy
            code={rendered.blocks[Number(slot.dataset.codeSlot)]?.code || ""}
          />,
          slot,
          "code-" + slot.dataset.codeSlot,
        ),
      )}
    </>
  );
}

export default function Notes({ api }) {
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState(null);
  const [linkCatalog, setLinkCatalog] = useState([]);
  const [selected, setSelected] = useState(
    new URLSearchParams(location.search).get("note") || "",
  );
  const [note, setNote] = useState(null);
  const [error, setError] = useState("");
  const [noteError, setNoteError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const article = useRef(null);
  const chatThreads = useRef(Object.create(null));
  const modeButton = useRef(null);
  const [reading, setReading] = useState(false);
  const [webURL, setWebURL] = useState(null);
  const [directoryWidth, setDirectoryWidth] = useState(280);
  const [directoryOpen, setDirectoryOpen] = useState(true);
  const [directoryPanel, setDirectoryPanel] = useState("");
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [compact, setCompact] = useState(
    () => matchMedia("(max-width:759px)").matches,
  );
  const directoryOverlay = reading || (compact && Boolean(selected));
  useEffect(() => {
    const media = matchMedia("(max-width:759px)");
    const change = () => setCompact(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => setOverlayOpen(false), [reading, compact, selected]);
  useResumeNote(linkCatalog, selected, setSelected, setReading);
  useReadingPosition(
    article,
    catalog && selected === note?.path ? selected : "",
  );
  const [showSettings, setShowSettings] = useState(false);
  const [display, setDisplay, displaySaved] = useReaderSettings();
  const [expanded, setExpanded] = useState(() => new Set(["vllm-learning"]));
  useEffect(() => {
    if (!selected) return;
    const folder = selected.includes("/")
      ? selected.slice(0, selected.lastIndexOf("/"))
      : "笔记库";
    setExpanded((previous) =>
      previous.has(folder) ? previous : new Set([...previous, folder]),
    );
  }, [selected]);
  React.useLayoutEffect(() => {
    document.body.classList.toggle("notes-reading-mode", reading);
    const escape = (e) => {
      if (
        e.key === "Escape" &&
        !document.querySelector("dialog.note-web-reader[open]")
      ) {
        setReading(false);
        requestAnimationFrame(() =>
          modeButton.current
            ?.querySelector("button")
            ?.focus({ preventScroll: true }),
        );
      }
    };
    if (reading) {
      document.addEventListener("keydown", escape);
      article.current?.focus({ preventScroll: true });
    }
    return () => {
      document.body.classList.remove("notes-reading-mode");
      document.removeEventListener("keydown", escape);
    };
  }, [reading]);
  function toggleReading() {
    keepParagraph(article);
    setReading((value) => !value);
    if (reading)
      requestAnimationFrame(() =>
        modeButton.current
          ?.querySelector("button")
          ?.focus({ preventScroll: true }),
      );
  }
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      api("notes?q=" + encodeURIComponent(query), { signal: controller.signal })
        .then((data) => {
          setCatalog(data);
          if (!query) setLinkCatalog(data.notes || []);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, revision]);
  useEffect(() => {
    setNote(null);
    setNoteError("");
    if (!selected) return;
    const controller = new AbortController();
    api("notes?path=" + encodeURIComponent(selected), {
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data.content === undefined) throw Error("笔记库尚未连接");
        setNote(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setNoteError(e.message);
      });
    return () => controller.abort();
  }, [selected, revision]);
  const rendered = useMemo(
    () => (note ? renderNote(note.content, note.path, linkCatalog) : ""),
    [note, linkCatalog],
  );
  const groups = useMemo(() => {
    const result = new Map();
    for (const n of catalog?.notes || []) {
      const folder = n.path.includes("/")
        ? n.path.slice(0, n.path.lastIndexOf("/"))
        : "笔记库";
      if (!result.has(folder)) result.set(folder, []);
      result.get(folder).push(n);
    }
    return [...result];
  }, [catalog]);
  function openNote(path) {
    setOverlayOpen(false);
    setSelected(path);
    history.replaceState(null, "", "/notes/?note=" + encodeURIComponent(path));
  }
  return (
    <div
      className="notes-page"
      onClick={(e) => {
        if (
          e.defaultPrevented ||
          e.metaKey ||
          e.ctrlKey ||
          e.shiftKey ||
          e.altKey ||
          e.button !== 0
        )
          return;
        const link = e.target.closest?.(".markdown-note a[href]");
        if (
          !link ||
          !/^https?:$/.test(link.protocol) ||
          link.origin === location.origin ||
          link.username ||
          link.password
        )
          return;
        e.preventDefault();
        setWebURL(link.href);
      }}
      style={readerStyle(display)}
      data-wide-reader={
        display.unlimitedWidth || display.width > READER_DEFAULTS.width
      }
    >
      {webURL !== null && (
        <NoteWebReader
          api={api}
          initial={webURL}
          onReflow={() => keepParagraph(article)}
          close={() => setWebURL(null)}
        />
      )}
      <div className="page-heading">
        <div>
          <Tag color="app-green" size="small">
            岛屿图书馆
          </Tag>
          <h1>Obsidian 笔记</h1>
          <p>安静地翻阅，找回自己的想法。</p>
        </div>
        <Tag color="app-green">只读空间</Tag>
      </div>
      <NoteListening api={api} note={note} />
      {error ? (
        <Card>
          <p role="alert">{error}</p>
          <Button onClick={() => setRevision((x) => x + 1)}>重新加载</Button>
        </Card>
      ) : !catalog ? (
        <p role="status">正在打开笔记库…</p>
      ) : catalog.state === "unconfigured" ? (
        <Card className="notes-connect" type="dashed">
          <BookOpenIcon size={58} />
          <h2>给笔记留好了一个位置</h2>
          <p>
            Obsidian Sync 尚未连接。完成账号连接后，
            <br />
            就能在这里浏览目录、阅读笔记和搜索全文。
          </p>
          <Tag color="app-yellow">等待连接笔记库</Tag>
          <p className="muted">
            此处只读，不会修改你的云端笔记，也不会把内容发送给 AI。
          </p>
          <Button
            icon={<RefreshIcon size={18} />}
            onClick={() => setRevision((x) => x + 1)}
          >
            检查连接
          </Button>
        </Card>
      ) : (
        <>
          <div className="notes-toolbar">
            <span className="muted">服务器上的笔记副本 · 只读浏览</span>
            <Button
              size="small"
              icon={<RefreshIcon size={18} />}
              onClick={() => setRevision((x) => x + 1)}
            >
              刷新副本
            </Button>
          </div>
          <div
            className={`notes-workspace ${note && note.path === selected ? "has-note-chat" : ""}`}
          >
            <NoteWindow
              open={directoryOverlay ? overlayOpen : directoryOpen}
              setOpen={directoryOverlay ? setOverlayOpen : setDirectoryOpen}
              panel={directoryPanel}
              setPanel={setDirectoryPanel}
              reading={reading}
              onDirectoryWidth={setDirectoryWidth}
            >
              <label htmlFor="notes-search">搜索笔记</label>
              <Input
                id="notes-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="标题或正文中的关键词"
              />
              <p className="muted" role="status">
                {loading
                  ? "正在搜索…"
                  : `${catalog.notes.length} 篇${query ? "匹配笔记" : "笔记"}`}
              </p>
              {catalog.truncated && (
                <p role="status">笔记库较大，当前结果已达到扫描上限。</p>
              )}
              {catalog.skipped > 0 && (
                <p className="muted">
                  {catalog.skipped} 个文件未能读取（过大或格式不支持）。
                </p>
              )}
              {!loading && !catalog.notes.length && (
                <p>
                  {query
                    ? "没有找到匹配的笔记，换个关键词试试。"
                    : "还没有 Markdown 笔记，等待同步完成后刷新。"}
                </p>
              )}
              {groups.map(([folder, notes]) => (
                <details
                  key={folder}
                  open={query.trim() ? true : expanded.has(folder)}
                  className="notes-folder"
                  onToggle={(e) => {
                    if (query.trim()) return;
                    const open = e.currentTarget.open;
                    setExpanded((previous) => {
                      if (previous.has(folder) === open) return previous;
                      const next = new Set(previous);
                      open ? next.add(folder) : next.delete(folder);
                      return next;
                    });
                  }}
                >
                  <summary>{folder}</summary>
                  {notes.map((n) => (
                    <div key={n.path} className="note-item">
                      <Button
                        type={selected === n.path ? "primary" : "text"}
                        onClick={() => openNote(n.path)}
                        title={n.path}
                      >
                        {n.title}
                      </Button>
                      {n.excerpt && <p className="note-excerpt">{n.excerpt}</p>}
                    </div>
                  ))}
                </details>
              ))}
            </NoteWindow>
            <Card className="note-reader">
              <article ref={article} tabIndex={-1} aria-label="笔记正文">
                {noteError ? (
                  <p role="alert">{noteError}</p>
                ) : note ? (
                  <>
                    <div ref={modeButton} className="note-reading-controls">
                      <Button onClick={toggleReading} aria-pressed={reading}>
                        {reading ? "退出阅读模式" : "进入阅读模式"}
                      </Button>
                      <Button
                        aria-expanded={showSettings}
                        aria-controls="reader-settings"
                        onClick={() => setShowSettings((value) => !value)}
                      >
                        {showSettings ? "收起显示设置" : "显示设置"}
                      </Button>
                      <button
                        type="button"
                        className="note-chat-icon"
                        aria-label="打开网页浏览器"
                        title="打开网页浏览器"
                        onClick={() => setWebURL("")}
                      >
                        <GlobeIcon size={21} />
                      </button>
                      {reading && <span className="muted">Esc 退出</span>}
                    </div>
                    {showSettings && (
                      <ReaderSettings
                        settings={display}
                        setSettings={setDisplay}
                        saved={displaySaved}
                      />
                    )}
                    <div
                      className="reader-surface"
                      data-theme={display.theme}
                      data-wrap-code={display.wrapCode}
                    >
                      <div className="note-meta">
                        <span>{note.path}</span>
                        <span>
                          文件更新于{" "}
                          {new Date(note.updated * 1000).toLocaleString(
                            "zh-CN",
                          )}
                        </span>
                      </div>
                      <h2>{note.title}</h2>
                      <MarkdownNote
                        key={note.path}
                        allowQuote
                        rendered={rendered}
                        theme={display.theme}
                      />
                      <p className="note-footnote">
                        只读副本 ·
                        附件尚未同步；嵌入笔记以链接展示。文件更新时间不代表最近同步时间。
                      </p>
                    </div>
                  </>
                ) : (
                  <div className="notes-empty">
                    <LeafIcon size={50} />
                    <h2>{selected ? "正在翻开笔记…" : "从左侧选一篇笔记"}</h2>
                    <p>也可以搜索标题或正文，找到想重温的内容。</p>
                  </div>
                )}
              </article>
            </Card>
            {note && note.path === selected && (
              <NoteChat
                key={selected}
                api={api}
                note={note}
                article={article}
                threads={chatThreads}
                blocks={rendered.blocks}
                directoryWidth={directoryWidth}
                reading={reading}
                wide={
                  display.unlimitedWidth ||
                  display.width > READER_DEFAULTS.width
                }
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
