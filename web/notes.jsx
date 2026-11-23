import React, { useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Input, Tag } from "animal-island-ui";
import { BookOpenIcon, RefreshIcon, LeafIcon } from "naive-icons";
import { marked } from "marked";
import DOMPurify from "dompurify";

// Links stay within the read-only notes API. Never load remote images or embedded HTML.
function renderNote(content, currentPath) {
  const clean = DOMPurify.sanitize(marked.parse(content, { async: false }), {
    ALLOWED_TAGS: [
      "p",
      "br",
      "hr",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "del",
      "blockquote",
      "pre",
      "code",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "a",
    ],
    ALLOWED_ATTR: ["href", "title"],
  });
  const doc = new DOMParser().parseFromString(clean, "text/html");
  for (const a of doc.querySelectorAll("a")) {
    const href = a.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      a.target = "_blank";
      a.rel = "noreferrer noopener";
    } else if (
      !href.startsWith("/") &&
      !href.includes(":") &&
      /\.md(?:#.*)?$/i.test(href)
    ) {
      try {
        const relative = new URL(
          href,
          "https://notes.invalid/" +
            currentPath.split("/").map(encodeURIComponent).join("/"),
        );
        a.href =
          "/notes/?note=" +
          encodeURIComponent(decodeURIComponent(relative.pathname.slice(1)));
      } catch {
        a.removeAttribute("href");
      }
    } else {
      a.removeAttribute("href");
    }
  }
  return doc.body.innerHTML;
}

export default function Notes({ api }) {
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState(null);
  const [selected, setSelected] = useState(
    new URLSearchParams(location.search).get("note") || "",
  );
  const [note, setNote] = useState(null);
  const [error, setError] = useState("");
  const [noteError, setNoteError] = useState("");
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const article = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    const timer = setTimeout(() => {
      api("notes?q=" + encodeURIComponent(query), { signal: controller.signal })
        .then(setCatalog)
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
        if (data.content === undefined) throw Error("笔记库尚未连接");
        setNote(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setNoteError(e.message);
      });
    return () => controller.abort();
  }, [selected, revision]);
  const rendered = useMemo(
    () => (note ? renderNote(note.content, note.path) : ""),
    [note],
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
    setSelected(path);
    history.replaceState(null, "", "/notes/?note=" + encodeURIComponent(path));
    if (matchMedia("(max-width: 700px)").matches)
      article.current?.scrollIntoView({ behavior: "smooth" });
  }
  return (
    <div className="notes-page">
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
          <div className="notes-workspace">
            <aside className="notes-directory" aria-label="笔记目录">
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
                <details key={folder} open className="notes-folder">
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
            </aside>
            <Card className="note-reader">
              <article ref={article} aria-label="笔记正文">
                {noteError ? (
                  <p role="alert">{noteError}</p>
                ) : note ? (
                  <>
                    <div className="note-meta">
                      <span>{note.path}</span>
                      <span>
                        文件更新于{" "}
                        {new Date(note.updated * 1000).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    <h2>{note.title}</h2>
                    <div
                      className="markdown-note"
                      dangerouslySetInnerHTML={{ __html: rendered }}
                    />
                    <p className="note-footnote">
                      只读副本 ·
                      暂不展示附件和嵌入内容；文件更新时间不代表最近同步时间。
                    </p>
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
          </div>
        </>
      )}
    </div>
  );
}
