import React, { useEffect, useRef, useState, useLayoutEffect } from "react";

import { createHistory } from "./claude-history.mjs";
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
const Turn = React.memo(function Turn(m) {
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
    <article
      data-speaker={m.role}
      aria-label={m.role === "user" ? "我" : "Claude"}
    >
      <div>{content}</div>
    </article>
  );
});
const Turns = React.memo(function Turns({ messages }) {
  return messages.map((m, i) => <Turn key={i} role={m.role} text={m.text} />);
});

export default function ContextScroll({
  id,
  api,
  terminal,
  historyFrame,
  appearance,
  children,
}) {
  const [data, setData] = useState(null);
  const timeline = useRef(),
    history = useRef(),
    rail = useRef(),
    jump = useRef();
  const following = useRef(true);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const route = "claude/sessions/" + id + "/context";
    const el = timeline.current;
    const update = createHistory();
    let pending = false,
      queued = false,
      ready = false,
      last = 0,
      due = Infinity,
      timer;
    function render(term, result, reset) {
      const next = update(term, result, reset);
      if (next) React.startTransition(() => setData(next));
    }
    // Output can arrive dozens of times per second. Only refetch after
    // activity, with a shorter interval when the reader scrolls up.
    function schedule(reading = false) {
      if (controller.signal.aborted || document.hidden) return;
      if (pending) {
        queued = true;
        return;
      }
      const now = Date.now();
      const at = Math.max(
        now + (reading ? 100 : 1500),
        last + (reading ? 2500 : 15000),
      );
      if (at >= due) return;
      clearTimeout(timer);
      due = at;
      timer = setTimeout(load, at - now);
    }
    async function load() {
      due = Infinity;
      if (controller.signal.aborted || document.hidden) return;
      pending = true;
      queued = false;
      last = Date.now();
      try {
        const options = { signal: controller.signal };
        if (!ready && !(await api(route + "?probe=1", options)).available)
          return;
        const result = await api(route, options);
        if (controller.signal.aborted || !terminal.current) return;
        ready = !!result.messages?.length;
        if (ready) render(terminal.current, result, false);
      } catch {
        // Keep the live buffer scrollable through a transient context failure.
      } finally {
        pending = false;
        if (queued || !ready) schedule(queued && !following.current);
      }
    }
    historyFrame.current = (term, reset) => {
      render(term, undefined, reset);
      schedule(!following.current);
    };
    const refresh = () => schedule(true);
    const scroll = () => {
      if (el.scrollTop + el.clientHeight < el.scrollHeight - 1) refresh();
    };
    const wheel = (event) => {
      if (event.deltaY < 0 && !event.ctrlKey) refresh();
    };
    void load();
    el.addEventListener("wheel", wheel, { capture: true, passive: true });
    el.addEventListener("scroll", scroll);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      historyFrame.current = null;
      controller.abort();
      clearTimeout(timer);
      el.removeEventListener("wheel", wheel, true);
      el.removeEventListener("scroll", scroll);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [api, id, terminal, historyFrame]);

  const enabled = !!(data?.messages.length || data?.pending);
  // One native scroll surface. The live terminal follows the final saved
  // line, then sticks to the viewport while xterm advances its own rows.
  useLayoutEffect(() => {
    if (!enabled) {
      following.current = true;
      return;
    }
    const el = timeline.current,
      term = terminal.current,
      slider = rail.current;
    const body = history.current,
      screen = el.querySelector(".xterm-screen");
    let row = 0,
      height = 0,
      width = 0,
      base = -1,
      syncing = false,
      frame;
    const max = () => el.scrollHeight - el.clientHeight;
    function sync() {
      const end = max(),
        top = el.scrollTop;
      following.current = top >= end - 1;
      const n = Math.max(0, Math.min(base, Math.round((top - height) / row)));
      if (term.buffer.active.viewportY !== n) {
        syncing = true;
        term.scrollToLine(n);
        syncing = false;
      }
      slider.value = String(end ? Math.round((1000 * top) / end) : 1000);
      jump.current.hidden = following.current;
    }
    function measure() {
      const oldHeight = height,
        oldTop = el.scrollTop,
        reflow = width !== body.offsetWidth;
      width = body.offsetWidth;
      const b = term.buffer.active;
      const first = base < 0;
      base = b.baseY;
      row =
        screen.getBoundingClientRect().height / term.rows ||
        appearance.fontSize;
      el.style.setProperty("--terminal-row", row + "px");
      el.style.setProperty("--live-backlog", Math.round(base * row) + "px");
      height = body.offsetHeight;
      if (first && following.current && b.viewportY < base)
        el.scrollTop = height + b.viewportY * row;
      else if (following.current) el.scrollTop = max();
      // Appending history below the reader must not move the first visible row.
      else if (!first && oldHeight && oldTop < oldHeight)
        el.scrollTop = reflow
          ? Math.round((oldTop * height) / oldHeight)
          : oldTop;
      else if (!first) el.scrollTop = height + b.viewportY * row;
      sync();
    }
    function move(top) {
      el.scrollTop = top;
      sync();
    }
    function scrollLive(y) {
      if (syncing) return;
      if (term.buffer.active.baseY !== base) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
      } else if (
        el.scrollTop >= height &&
        Math.abs(el.scrollTop - height - y * row) > row / 2
      ) {
        move(height + y * row);
      }
    }
    function wheel(e) {
      if (e.ctrlKey || !e.deltaY) return;
      e.stopPropagation();
      e.preventDefault();
      const scale =
        e.deltaMode === 1 ? row : e.deltaMode === 2 ? el.clientHeight : 1;
      move(el.scrollTop + e.deltaY * scale);
    }
    const touch = (e) => e.stopPropagation();
    const input = () => move((max() * Number(slider.value)) / 1000);
    const bottom = () => {
      move(max());
      term.focus();
    };
    function key(e) {
      if (following.current) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        bottom();
      } else if (
        e.target.closest(".xterm") &&
        !e.ctrlKey &&
        !e.metaKey &&
        (e.key.length === 1 || e.key === "Enter" || e.key === "Backspace")
      ) {
        move(max());
      }
    }
    measure();
    const sizes = new ResizeObserver(measure);
    for (const node of [body, screen, el]) sizes.observe(node);
    const onScroll = term.onScroll(scrollLive);
    const onWrite = term.onWriteParsed(() => {
      if (term.buffer.active.baseY !== base) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(measure);
      }
    });
    const button = jump.current;
    const events = [
      [el, "scroll", sync],
      [el, "wheel", wheel],
      [el, "touchstart", touch],
      [el, "touchmove", touch],
      [slider, "input", input],
      [button, "click", bottom],
      [el.parentElement, "keydown", key],
    ];
    for (const [node, event, listener] of events)
      node.addEventListener(event, listener, {
        capture: true,
        passive: event.startsWith("touch"),
      });
    return () => {
      for (const [node, event, listener] of events)
        node.removeEventListener(event, listener, true);
      onScroll.dispose();
      onWrite.dispose();
      sizes.disconnect();
      cancelAnimationFrame(frame);
      el.style.removeProperty("--live-backlog");
    };
  }, [enabled, terminal, appearance]);
  return (
    <>
      <div
        className={"claude-timeline" + (enabled ? " has-context" : "")}
        ref={timeline}
      >
        {enabled && (
          <div
            className="context-body"
            tabIndex={0}
            ref={history}
            aria-label="Claude 会话上下文"
            style={{
              fontFamily: fonts[appearance.font],
              fontSize: appearance.fontSize,
            }}
          >
            <Turns messages={data.messages} />
            {data.pending && (
              <div className="context-stream">{data.pending}</div>
            )}
            {data.truncated && <p>部分记录过大，未完整显示</p>}
          </div>
        )}
        <div className="claude-live-track">{children}</div>
      </div>
      {enabled && (
        <>
          <button
            type="button"
            className="context-return"
            ref={jump}
            hidden
            aria-label="回到实时终端"
            title="回到实时终端"
          >
            ↓
          </button>
          <input
            ref={rail}
            type="range"
            aria-label="滚动 Claude 会话上下文"
            title="滚动终端记录"
            className="context-rail"
            min="0"
            max="1000"
            defaultValue="1000"
          />
        </>
      )}
    </>
  );
}
