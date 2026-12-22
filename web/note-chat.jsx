import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button, Tag } from "animal-island-ui";
import ChatMarkdown from "./chat-markdown.jsx";
import {
  selectedNoteText,
  formulaText,
  diagramText,
} from "./note-selection.js";
import NoteChatWindow from "./note-chat-window.jsx";

function blank() {
  return {
    id: crypto.randomUUID(),
    messages: [],
    title: "",
    text: "",
    selection: "",
  };
}

// A prompt may include a long selection. Keep the marker labelled with the
// actual question, and mount the original quoted Markdown only when expanded.
function Question({ message }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      {message.quote && (
        <details
          className="note-chat-quote"
          onToggle={(e) => setExpanded(e.currentTarget.open)}
        >
          <summary>引用的正文 · {Array.from(message.quote).length} 字</summary>
          {expanded && <ChatMarkdown content={message.quote} inlineDiagrams />}
        </details>
      )}
      <ChatMarkdown content={message.prompt} inlineDiagrams />
    </>
  );
}

function PromptMarkers({ messages, log }) {
  const marks = useRef(null);
  const [active, setActive] = useState(0);
  const [preview, setPreview] = useState(null);
  const prompts = messages.filter((m) => m.role === "user");
  useEffect(() => {
    const root = log.current;
    const questions = [...root.querySelectorAll(".note-chat-message.user")];
    function sync() {
      if (!root.clientHeight) return;
      const bottom =
        root.scrollTop + root.clientHeight >= root.scrollHeight - 2;
      const index = bottom
        ? questions.length - 1
        : questions.findLastIndex((el) => el.offsetTop <= root.scrollTop + 20);
      setActive(Math.max(0, index));
    }
    const observer = new ResizeObserver(sync);
    observer.observe(root);
    observer.observe(root.firstElementChild);
    root.addEventListener("scroll", sync);
    sync();
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", sync);
    };
  }, [messages, log]);
  useEffect(() => {
    const nav = marks.current;
    const button = nav.children[active];
    if (!button) return;
    if (
      button.offsetTop < nav.scrollTop ||
      button.offsetTop + button.offsetHeight > nav.scrollTop + nav.clientHeight
    )
      nav.scrollTop = button.offsetTop - nav.clientHeight / 2;
  }, [active]);
  function jump(index) {
    const root = log.current;
    const question = root.querySelectorAll(".note-chat-message.user")[index];
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.scrollTo({
      top: question.offsetTop,
      behavior: reduced ? "instant" : "smooth",
    });
    if (!reduced)
      question.animate(
        [
          { backgroundColor: "var(--animal-primary-color-bg)" },
          { backgroundColor: "transparent" },
        ],
        { duration: 1000 },
      );
    setActive(index);
    setPreview(null);
  }
  function show(button, index) {
    const { top, height } = button.getBoundingClientRect();
    setPreview({
      index,
      top:
        top +
        height / 2 -
        marks.current.parentElement.getBoundingClientRect().top,
    });
  }
  return (
    <>
      <nav
        className="note-chat-markers"
        aria-label="提问定位"
        ref={marks}
        onScroll={() => setPreview(null)}
      >
        {prompts.map(({ prompt }, index) => (
          <button
            key={index}
            type="button"
            aria-label={"第 " + (index + 1) + " 个提问 " + prompt.slice(0, 120)}
            aria-current={active === index ? "location" : undefined}
            onMouseEnter={(e) => show(e.currentTarget, index)}
            onMouseLeave={() => setPreview(null)}
            onFocus={(e) => show(e.currentTarget, index)}
            onBlur={() => setPreview(null)}
            onClick={() => jump(index)}
          />
        ))}
      </nav>
      {preview && prompts[preview.index] && (
        <div
          className="note-chat-tooltip"
          aria-hidden="true"
          style={{ top: preview.top }}
        >
          {preview.index + 1} · {prompts[preview.index].prompt.slice(0, 160)}
        </div>
      )}
    </>
  );
}

export default function NoteChat({
  api,
  note,
  article,
  threads,
  blocks,
  directoryWidth,
  reading,
  wide,
}) {
  // The first item is active. Only completed exchanges go into a thread.
  const [items, setItems] = useState(
    () => threads.current[note.path] || [blank()],
  );
  const [{ messages, text, selection }] = items;
  const [pending, setPending] = useState(null);
  const busy = Boolean(pending);
  const [panel, setPanel] = useState("");
  useEffect(() => {
    threads.current[note.path] = items;
  }, [items, note.path, threads]);
  const update = useCallback(
    (patch) =>
      setItems(([current, ...others]) => [{ ...current, ...patch }, ...others]),
    [],
  );
  const setText = (text) => update({ text });
  function activateThread(item) {
    if (busy) return;
    setItems((list) => [item, ...list.filter((other) => other.id !== item.id)]);
    setPanel("");
    setError("");
  }
  const canCreate = !busy && Boolean(messages.length || text || selection);
  const history = panel === "history" && (
    <section className="note-chat-drawer" aria-label="本篇对话">
      <div className="note-chat-actions">
        <h3>本篇对话 · {items.length}</h3>
        <Button
          size="small"
          disabled={!canCreate}
          onClick={() => activateThread(blank())}
        >
          新对话
        </Button>
      </div>
      <p className="muted">
        {busy
          ? "请在回答结束或停止生成后切换。"
          : "仅在当前页面保留，刷新或退出后清除。"}
      </p>
      {items.map((item, index) => (
        <button
          type="button"
          className="note-chat-thread"
          key={item.id}
          disabled={busy && index !== 0}
          aria-current={index === 0 ? "true" : undefined}
          onClick={() => (index === 0 ? setPanel("") : activateThread(item))}
        >
          <strong>{item.title || item.text.trim() || "新对话"}</strong>
          <small>
            {index === 0 ? "当前 · " : ""}
            {item.messages.length / 2} 轮
            {item.text || item.selection ? " · 草稿" : ""}
          </small>
        </button>
      ))}
    </section>
  );
  const [error, setError] = useState("");
  const [open, setOpen] = useState(
    () => !matchMedia("(max-width: 1803px)").matches,
  );
  const request = useRef(null);
  const log = useRef(null);
  useEffect(() => {
    const compact = matchMedia("(max-width: 1803px)");
    const changed = () => setOpen(!compact.matches);
    compact.addEventListener("change", changed);
    return () => compact.removeEventListener("change", changed);
  }, []);
  useEffect(() => () => request.current?.abort(), []);
  // Opening the layout menu or minimizing should not lose the current turn.
  const lastTimeline = useRef(null);
  useEffect(() => {
    if (
      !open ||
      panel ||
      (lastTimeline.current?.messages === messages &&
        lastTimeline.current.busy === busy)
    )
      return;
    lastTimeline.current = { messages, busy };
    const root = log.current;
    const questions = root.querySelectorAll(".note-chat-message.user");
    const latest = questions[questions.length - 1];
    root.scrollTop = latest?.offsetTop ?? 0;
  }, [messages, busy, open, panel]);
  useEffect(() => {
    const surface = article.current?.querySelector(".reader-surface");
    if (!surface) return;
    function choose(quote) {
      if (!quote || request.current) return;
      if (Array.from(quote).length > 3000) {
        update({ selection: "" });
        setError("选中内容超过 3000 字，请缩小选区。公式与图表需完整引用。");
        return;
      }
      update({ selection: quote });
      setError("");
    }
    function capture() {
      choose(selectedNoteText(surface, window.getSelection(), blocks));
    }
    function activate(e) {
      const diagram = e.target.closest?.("figure.note-diagram");
      if (
        diagram &&
        e.type === "click" &&
        e.target.closest(".quote-diagram, .note-diagram-scroll img")
      ) {
        choose(diagramText(diagram, blocks));
        setOpen(true);
        setPanel("");
        return;
      }
      const math = e.target.closest?.(".note-math");
      if (!math || !surface.contains(math)) return;
      if (e.type === "keydown" && !["Enter", " "].includes(e.key)) return;
      if (e.type === "click" && !window.getSelection()?.isCollapsed) return;
      if (e.type === "keydown") e.preventDefault();
      choose(formulaText(math));
      setPanel("");
      setOpen(true);
    }
    const formulas = [...surface.querySelectorAll(".note-math")];
    const previous = formulas.map((el) => [
      el,
      el.getAttribute("role"),
      el.getAttribute("tabindex"),
      el.getAttribute("title"),
    ]);
    for (const el of formulas) {
      el.setAttribute("role", "button");
      el.tabIndex = 0;
      el.title = "点击或按 Enter 选中完整公式提问";
    }
    document.addEventListener("selectionchange", capture);
    surface.addEventListener("click", activate);
    surface.addEventListener("keydown", activate);
    return () => {
      document.removeEventListener("selectionchange", capture);
      surface.removeEventListener("click", activate);
      surface.removeEventListener("keydown", activate);
      for (const [el, ...attrs] of previous) {
        ["role", "tabindex", "title"].forEach((key, i) =>
          attrs[i] === null
            ? el.removeAttribute(key)
            : el.setAttribute(key, attrs[i]),
        );
      }
    };
  }, [article, blocks, update]);
  async function send(e) {
    e.preventDefault();
    if (request.current || !text.trim()) return;
    const prompt = text.trim(),
      quote = selection,
      previous = messages;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    const content = quote
      ? `针对这段内容：\n> ${quote.replaceAll("\n", "\n> ")}\n\n${prompt}`
      : prompt;
    const question = { role: "user", prompt, quote, content };
    setPending(question);
    try {
      const data = await api("generate", {
        method: "POST",
        signal: controller.signal,
        body: {
          mode: "notes",
          notePath: note.path,
          noteSelection: quote,
          prompt,
          history: previous
            .slice(-20)
            .map(({ role, content }) => ({ role, content })),
        },
      });
      if (controller.signal.aborted) return;
      const next = [
        ...previous,
        question,
        { role: "assistant", content: data.text },
      ];
      update({
        messages: next,
        title: items[0].title || prompt,
        text: "",
        selection: "",
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      // An aborted request must never write into a different note's thread.
      request.current = null;
      setPending(null);
    }
  }
  const visible = React.useMemo(
    () => (pending ? [...messages, pending] : messages),
    [messages, pending],
  );
  const truncated = React.useMemo(
    () => new TextEncoder().encode(note.content).length > 120000,
    [note.content],
  );
  return (
    <NoteChatWindow
      open={open}
      setOpen={setOpen}
      reading={reading}
      wide={wide}
      panel={panel}
      setPanel={setPanel}
      history={history}
      directoryWidth={directoryWidth}
    >
      <div className="note-chat-context">
        <Tag color="app-green">当前笔记</Tag>
        <span title={note.path}>{note.title}</span>
      </div>
      <div className="note-chat-timeline" key={items[0].id}>
        <div
          className="note-chat-log"
          ref={log}
          role="log"
          aria-label="笔记问答"
          aria-live="polite"
          aria-busy={busy}
        >
          <div>
            {truncated && (
              <p role="status">
                这篇笔记较长，仅附上正文前 120 KB；可选中后面的段落提问。
              </p>
            )}
            {!messages.length && !busy && (
              <div className="note-chat-empty">
                <p>读到不明白的地方，直接问。</p>
                <p className="muted">
                  选中正文、点击公式或 Mermaid 图表即可引用，最多 3000
                  字。发送时通过 sub2api 附上本篇笔记和最近 10 轮对话。
                </p>
                {[
                  "这篇笔记的核心思路是什么？",
                  "解释笔记中的关键公式和维度",
                  "用一个例子说明这段代码",
                ].map((q) => (
                  <Button
                    key={q}
                    size="small"
                    type="text"
                    onClick={() => setText(q)}
                  >
                    {q}
                  </Button>
                ))}
              </div>
            )}
            {visible.map((m, i) => (
              <div className={`note-chat-message ${m.role}`} key={i}>
                <strong>{m.role === "user" ? "你" : "笔记助手"}</strong>
                {m.role === "assistant" ? (
                  <ChatMarkdown content={m.content} inlineDiagrams />
                ) : (
                  <Question message={m} />
                )}
              </div>
            ))}
            {busy && <p role="status">正在结合笔记思考…</p>}
          </div>
        </div>
        {visible.length > 0 && <PromptMarkers messages={visible} log={log} />}
      </div>
      {selection && !busy && (
        <div className="note-chat-selection">
          <div className="note-chat-actions">
            <span>已选正文 · {Array.from(selection).length} 字</span>
            <Button size="small" onClick={() => update({ selection: "" })}>
              清除选区
            </Button>
          </div>
          <blockquote aria-label="已选正文预览">
            <ChatMarkdown content={selection} inlineDiagrams />
          </blockquote>
        </div>
      )}
      {error && (
        <p role="alert" className="note-chat-error">
          {error}
        </p>
      )}
      <form onSubmit={send}>
        <textarea
          id="note-chat-question"
          aria-label="你的问题"
          value={text}
          disabled={busy}
          rows={2}
          maxLength={12000}
          placeholder="问点什么…  Ctrl / ⌘ + Enter 发送"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              (e.ctrlKey || e.metaKey) &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              send(e);
            }
          }}
        />
        <div className="note-chat-actions">
          <Button
            size="small"
            disabled={!canCreate}
            onClick={() => activateThread(blank())}
          >
            新对话
          </Button>
          {busy ? (
            <Button onClick={() => request.current?.abort()}>停止生成</Button>
          ) : (
            <Button type="primary" htmlType="submit" disabled={!text.trim()}>
              发送问题
            </Button>
          )}
        </div>
      </form>
    </NoteChatWindow>
  );
}
