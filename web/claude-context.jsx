import React, { useEffect, useRef, useState, useLayoutEffect } from "react";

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
  const reading = position < 1000;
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
    desired.current = value;
    setPosition(value);
    const el = view.current;
    if (el) el.scrollTop = ((el.scrollHeight - el.clientHeight) * value) / 999;
    if (value === 1000) {
      setData(null);
      requestAnimationFrame(() => terminal.current?.focus());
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
      ((el.scrollHeight - el.clientHeight) * desired.current) / 999;
  }, [data]);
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
      if (e.deltaY < 0 && !reading) {
        e.preventDefault();
        e.stopPropagation();
        move(999);
      }
    }
    node.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => node.removeEventListener("wheel", wheel, true);
  }, [available, reading]);
  if (!available) return null;
  return (
    <>
      {reading && (
        <section
          className="context-reader"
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
              fontSize: appearance.fontSize,
              lineHeight: appearance.lineHeight,
            }}
            onScroll={(e) => {
              const el = e.currentTarget,
                height = el.scrollHeight - el.clientHeight;
              if (height > 0) {
                desired.current = Math.round((999 * el.scrollTop) / height);
                setPosition(Math.max(0, Math.min(999, desired.current)));
              }
            }}
          >
            {!data
              ? "正在读取对话…"
              : data.error ||
                (!data.messages?.length
                  ? "当前会话还没有可读的问答"
                  : data.messages.map((m, i) => (
                      <article key={i}>
                        <b>{m.role === "user" ? "我" : "Claude"}</b>
                        <div>{m.text}</div>
                      </article>
                    )))}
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
