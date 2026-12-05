import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Tag } from "animal-island-ui";
import ChatMarkdown from "./chat-markdown.jsx";
import { selectedNoteText, formulaText } from "./note-selection.js";

export default function NoteChat({ api, note, article, threads }) {
  const [messages, setMessages] = useState(
    () => threads.current[note.path] || [],
  );
  const [text, setText] = useState("");
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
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
  useEffect(() => {
    log.current?.scrollTo(0, log.current.scrollHeight);
  }, [messages, busy, open]);
  useEffect(() => {
    const surface = article.current?.querySelector(".reader-surface");
    if (!surface) return;
    function choose(quote) {
      if (!quote) return;
      if (Array.from(quote).length > 3000) {
        setSelection("");
        setError("选中内容超过 3000 字，请缩小选区；公式不会被截断。");
        return;
      }
      setSelection(quote);
      setError("");
    }
    function capture() {
      choose(selectedNoteText(surface, window.getSelection()));
    }
    function activate(e) {
      const math = e.target.closest?.(".note-math");
      if (!math || !surface.contains(math)) return;
      if (e.type === "keydown" && !["Enter", " "].includes(e.key)) return;
      if (e.type === "click" && !window.getSelection()?.isCollapsed) return;
      if (e.type === "keydown") e.preventDefault();
      choose(formulaText(math));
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
  }, [article, note.content]);
  async function send(e) {
    e.preventDefault();
    if (request.current || !text.trim()) return;
    const prompt = text.trim(),
      quote = selection,
      previous = messages;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    const content = quote
      ? `针对这段内容：\n> ${quote.replaceAll("\n", "\n> ")}\n\n${prompt}`
      : prompt;
    setMessages([...previous, { role: "user", content }]);
    try {
      const data = await api("generate", {
        method: "POST",
        signal: controller.signal,
        body: {
          mode: "notes",
          notePath: note.path,
          noteSelection: quote,
          prompt,
          history: previous.slice(-20),
        },
      });
      if (controller.signal.aborted) return;
      const next = [
        ...previous,
        { role: "user", content },
        { role: "assistant", content: data.text },
      ];
      threads.current[note.path] = next;
      setMessages(next);
      setText("");
      setSelection("");
    } catch (e) {
      if (!controller.signal.aborted) setError(e.message);
      setMessages(previous);
    } finally {
      // An aborted request must never write into a different note's thread.
      request.current = null;
      setBusy(false);
    }
  }
  const truncated = new TextEncoder().encode(note.content).length > 120000;
  return (
    <Card className={`note-chat ${open ? "is-open" : ""}`}>
      <div className="note-chat-heading">
        <h2>问问这篇笔记</h2>
        <Button
          size="small"
          aria-expanded={open}
          aria-controls="note-chat-panel"
          onClick={() => setOpen(!open)}
        >
          {open ? "收起聊天" : "展开聊天"}
        </Button>
      </div>
      <div id="note-chat-panel" hidden={!open}>
        <div className="note-chat-context">
          <Tag color="app-green">当前笔记</Tag>
          <span title={note.path}>{note.title}</span>
        </div>
        <p className="muted">
          发送时附上当前笔记，经你的 sub2api
          回答。对话按笔记隔离，仅保留在本次页面中，回答参考最近 10 轮。
        </p>
        {truncated && (
          <p role="status">
            这篇笔记较长，仅附上正文前 120 KB；可选中后面的段落提问。
          </p>
        )}
        <div
          className="note-chat-log"
          ref={log}
          role="log"
          aria-label="笔记问答"
          aria-live="polite"
          aria-busy={busy}
        >
          {!messages.length && (
            <div className="note-chat-empty">
              <p>读到不明白的地方，直接问。</p>
              <p className="muted">
                也可以选中正文，或点击公式提问（保留完整 LaTeX）。选区最多 3000
                字。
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
          {messages.map((m, i) => (
            <div className={`note-chat-message ${m.role}`} key={i}>
              <strong>{m.role === "user" ? "你" : "笔记助手"}</strong>
              {m.role === "assistant" ? (
                <ChatMarkdown content={m.content} />
              ) : (
                <p>{m.content}</p>
              )}
            </div>
          ))}
          {busy && <p role="status">正在结合笔记思考…</p>}
        </div>
        {selection && (
          <div className="note-chat-selection">
            <span>已选正文 · {Array.from(selection).length} 字</span>
            <blockquote aria-label="已选正文预览">
              <ChatMarkdown content={selection} />
            </blockquote>
            <Button
              size="small"
              disabled={busy}
              onClick={() => setSelection("")}
            >
              清除选区
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="note-chat-error">
            {error}
          </p>
        )}
        <form onSubmit={send}>
          <label htmlFor="note-chat-question">你的问题</label>
          <textarea
            id="note-chat-question"
            value={text}
            disabled={busy}
            rows={3}
            maxLength={12000}
            placeholder="这条公式为什么这样推导？"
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
              disabled={busy || !messages.length}
              onClick={() => {
                threads.current[note.path] = [];
                setMessages([]);
                setError("");
              }}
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
      </div>
    </Card>
  );
}
