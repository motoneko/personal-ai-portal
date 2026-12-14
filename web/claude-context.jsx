import React, { useEffect, useRef, useState, useLayoutEffect } from "react";

import { fonts } from "./claude-appearance.jsx";
import { Marked } from "marked";
import DOMPurify from "dompurify";

const markdown = new Marked({
  renderer: {
    html() {
      return "";
    },
    image() {
      return "";
    },
  },
});
const Turns = React.memo(function Turns({ messages }) {
  return messages.map((m, i) => {
    let content = m.text;
    if (m.role === "assistant" && m.text.length < 100000) {
      try {
        const html = DOMPurify.sanitize(markdown.parse(m.text), {
          ALLOWED_TAGS: [
            "p",
            "code",
            "pre",
            "strong",
            "em",
            "del",
            "br",
            "ul",
            "ol",
            "li",
            "blockquote",
            "table",
            "thead",
            "tbody",
            "tr",
            "td",
            "th",
            "h1",
            "h2",
            "h3",
            "h4",
            "h5",
            "h6",
            "hr",
          ],
          ALLOWED_ATTR: [],
        });
        if (html.trim())
          content = (
            <div
              className="context-markdown"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
      } catch {
        /* malformed Markdown stays readable as plain text */
      }
    }
    return (
      <article key={i}>
        <b>{m.role === "user" ? "我" : "Claude"}</b>
        <div>{content}</div>
      </article>
    );
  });
});

// Reserve the lower quarter of the rail for xterm when it has scrollback.
function boundary(term) {
  const b = term.buffer.active;
  return b.baseY ? 1000 - Math.min(250, b.baseY) : 1000;
}

export default function ContextScroll({
  id,
  api,
  container,
  terminal,
  appearance,
}) {
  const route = "claude/sessions/" + id + "/context";
  const [available, setAvailable] = useState(false),
    [position, setPosition] = useState(1000),
    [data, setData] = useState(null);
  const view = useRef(),
    desired = useRef(1000);
  const [limit, setLimit] = useState(1000);
  const reading = position < limit;
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function probe() {
      try {
        if (
          !document.hidden &&
          (await api(route + "?probe=1", { signal: controller.signal }))
            .available
        ) {
          setAvailable(true);
          return;
        }
      } catch {}
      if (!controller.signal.aborted) timer = setTimeout(probe, 15000);
    }
    probe();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [route, api]);
  function move(value) {
    const term = terminal.current;
    if (!term) return;
    const edge = reading && value < limit ? limit : boundary(term);
    setLimit(edge);
    desired.current = value;
    setPosition(value);
    if (value >= edge) {
      setData(null);
      const b = term.buffer.active;
      if (value === 1000) term.scrollToBottom();
      else
        term.scrollToLine(
          Math.round((b.baseY * (value - edge)) / (1000 - edge)),
        );
      if (reading && value === 1000)
        requestAnimationFrame(() => {
          if (terminal.current === term) {
            term.refresh(0, term.rows - 1);
            term.focus();
          }
        });
    } else {
      if (!reading) term.scrollToBottom();
      const el = view.current;
      if (el)
        el.scrollTop =
          ((el.scrollHeight - el.clientHeight) * value) / (edge - 1);
    }
  }
  useEffect(() => {
    if (!reading) return;
    const screen = container.current.querySelector(".xterm");
    screen.inert = true;
    const controller = new AbortController();
    api(route, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setData({ error: e.message });
      });
    return () => {
      controller.abort();
      screen.inert = false;
    };
  }, [reading, api, route, container]);
  useLayoutEffect(() => {
    if (!data || !view.current) return;
    const el = view.current;
    el.scrollTop =
      ((el.scrollHeight - el.clientHeight) * desired.current) / (limit - 1);
  }, [data, limit]);
  useEffect(() => {
    if (!available) return;
    const node = container.current;
    function wheel(e) {
      if (e.ctrlKey) return;
      if (e.target.closest(".context-reader")) {
        const el = view.current;
        if (
          e.deltaY > 0 &&
          el &&
          el.scrollTop + el.clientHeight >= el.scrollHeight - 1
        ) {
          e.preventDefault();
          move(1000);
        }
        return;
      }
      const term = terminal.current;
      if (!term || !e.deltaY || reading) return;
      const b = term.buffer.active;
      if (e.deltaY > 0 && b.viewportY === b.baseY) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY < 0 && b.viewportY === 0) move(boundary(term) - 1);
      else {
        const lines =
          Math.sign(e.deltaY) *
          Math.max(
            1,
            Math.round(Math.abs(e.deltaY) / (e.deltaMode === 0 ? 20 : 1)),
          );
        term.scrollLines(lines);
        const edge = boundary(term);
        setLimit(edge);
        setPosition(edge + Math.round(((1000 - edge) * b.viewportY) / b.baseY));
      }
    }
    node.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => node.removeEventListener("wheel", wheel, true);
  }, [available, reading, limit]);
  if (!available) return null;
  return (
    <>
      {reading && (
        <section
          className={
            data?.messages?.length
              ? "context-reader"
              : "context-reader context-notice"
          }
          aria-label="Claude 会话上下文"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              move(1000);
            }
          }}
        >
          <header>
            <strong>会话上下文</strong>
            <button type="button" onClick={() => move(1000)}>
              回到实时终端 ↓
            </button>
          </header>
          <div
            className="context-body"
            tabIndex={0}
            ref={view}
            style={{
              fontFamily: fonts[appearance.font],
              fontSize: appearance.fontSize,
              lineHeight: Math.max(1.35, appearance.lineHeight),
            }}
            onScroll={(e) => {
              const el = e.currentTarget,
                height = el.scrollHeight - el.clientHeight;
              if (height > 0) {
                desired.current = Math.round(
                  ((limit - 1) * el.scrollTop) / height,
                );
                setPosition(Math.max(0, Math.min(limit - 1, desired.current)));
              }
            }}
          >
            {!data
              ? "正在读取对话…"
              : data.error ||
                (!data.messages?.length ? (
                  "当前会话还没有可读的问答"
                ) : (
                  <Turns messages={data.messages} />
                ))}
            {data?.truncated && <p>部分记录过大，未完整显示</p>}
          </div>
        </section>
      )}
      <input
        type="range"
        aria-label="滚动 Claude 会话上下文"
        title="向上拖动查看 Claude 对话，拉到底回到实时终端"
        className="context-rail"
        min="0"
        max="1000"
        value={position}
        onChange={(e) => move(Number(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            move(1000);
          }
        }}
      />
    </>
  );
}
