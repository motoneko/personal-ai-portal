import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Card } from "animal-island-ui";
import {
  GripIcon,
  CloseIcon,
  BookOpenIcon,
  ListIcon,
  MinusIcon,
  SidebarIcon,
  MessagesIcon,
} from "naive-icons";

const panelTypes = {
  translation: {
    title: "AI 翻译",
    label: "AI 翻译结果",
    name: "译文",
    rail: "web-reader-translation",
    card: "note-translation-card",
    defaults: { mode: "auto" },
  },
  directory: {
    title: "笔记目录",
    label: "笔记目录",
    name: "目录",
    rail: "notes-directory",
    card: "note-directory-card",
    defaults: { mode: "auto", width: 280, height: 700 },
  },
  chat: {
    title: "问问这篇笔记",
    label: "笔记助手",
    name: "聊天",
    rail: "note-chat-rail",
    card: "note-chat",
    defaults: { mode: "auto", width: 520, height: 700 },
  },
};
const modes = {
  auto: "自动",
  float: "自由悬浮",
  left: "左侧嵌入",
  right: "右侧嵌入",
};
const clamp = (n, min, max) => Math.max(min, Math.min(max, Math.round(n)));

function readLayout(key, defaults) {
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (saved && Object.hasOwn(modes, saved.mode)) {
      const layout = { ...defaults, mode: saved.mode };
      for (const prop of ["width", "height", "x", "y"])
        if (Number.isFinite(saved[prop])) layout[prop] = saved[prop];
      return layout;
    }
  } catch {
    /* Private browsing may disable storage. */
  }
  return defaults;
}

function viewport() {
  const visual = window.visualViewport;
  return {
    width: Math.floor(visual?.width ?? innerWidth),
    height: Math.floor(visual?.height ?? innerHeight),
    x: visual?.offsetLeft ?? 0,
    y: visual?.offsetTop ?? 0,
    page: document.documentElement.clientWidth,
  };
}

function IconButton({ label, active, onClick, children }) {
  return (
    <button
      type="button"
      className="note-chat-icon"
      aria-label={label}
      title={label}
      aria-expanded={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function noteSize({
  view,
  layout,
  directory,
  reading,
  wide,
  open,
  directoryWidth,
}) {
  // Auto only occupies space outside the original 1440px reader shell.
  // Explicit split layouts can share that space while keeping a readable column.
  const auto = layout.mode === "auto";
  const extra = clamp(view.page - 1440, 0, 544);
  const dockLimit = directory
    ? Math.min(520, view.page - 460)
    : (reading && wide ? view.page : Math.min(view.page, 1440) + extra) -
      56 -
      24 -
      (reading || !directoryWidth ? 0 : directoryWidth + 24) -
      380;
  const canDock =
    (directory ? !reading && dockLimit >= 240 : dockLimit >= 320) &&
    view.width >= 760;
  const dock =
    open &&
    canDock &&
    (auto ? directory || extra >= 364 : layout.mode !== "float")
      ? layout.mode === "left" || (directory && auto)
        ? "left"
        : "right"
      : "";
  const pad = 12;
  const maxWidth = dock ? dockLimit : Math.max(1, view.width - pad * 2);
  const maxHeight = Math.max(1, view.height - pad * 2);
  const minWidth = Math.min(directory ? 240 : 320, maxWidth),
    minHeight = Math.min(380, maxHeight);
  const width =
    dock && auto && !directory
      ? Math.min(extra - 24, reading && wide ? 416 : 520)
      : clamp(layout.width, minWidth, maxWidth);
  const height = clamp(layout.height, minHeight, maxHeight);
  return {
    extra,
    canDock,
    dock,
    pad,
    width,
    height,
    minWidth,
    maxWidth,
    minHeight,
    maxHeight,
  };
}

// The web preview can be smaller than the viewport. Keep floating panels
// inside its content area, leaving the browser toolbar and footer accessible.
function translationSize({ view, layout, open }) {
  const pad = 12;
  const canDock = !view.compact;
  const dock =
    !open || layout.mode === "float"
      ? ""
      : view.compact
        ? "bottom"
        : layout.mode === "left"
          ? "left"
          : "right";
  const bottom = dock === "bottom";
  const side = dock && !bottom;
  const maxWidth = Math.max(1, view.width - 2 * pad - (side ? 340 : 0));
  const minWidth = Math.min(284, maxWidth);
  const maxHeight = Math.max(
    1,
    view.height -
      2 * pad -
      (bottom ? Math.min(120, Math.round(view.height * 0.3)) : 0),
  );
  const minHeight = Math.min(220, maxHeight);
  const width = bottom
    ? maxWidth
    : clamp(layout.width ?? view.width * 0.34, minWidth, maxWidth);
  const height = side
    ? maxHeight
    : clamp(
        layout.height ?? view.height * (bottom ? 0.48 : 0.78),
        minHeight,
        maxHeight,
      );
  return {
    canDock,
    dock,
    pad,
    width,
    height,
    minWidth,
    maxWidth,
    minHeight,
    maxHeight,
  };
}

export default function NoteChatWindow({
  open,
  setOpen,
  reading,
  wide,
  panel,
  setPanel,
  history,
  directoryWidth,
  onDirectoryWidth,
  container,
  onClose,
  children,
}) {
  const rail = useRef(null),
    gesture = useRef(null);
  const directory = Boolean(onDirectoryWidth);
  const translation = Boolean(container);
  const kind = translation ? "translation" : directory ? "directory" : "chat";
  const {
    title,
    label,
    name,
    rail: railClass,
    card,
    defaults,
  } = panelTypes[kind];
  const layoutLabel = kind === "chat" ? "窗口布局" : name + "布局";
  const panelID = "note-" + kind + "-panel";
  const [view, setView] = useState(viewport);
  const key =
    "portal.notes." + kind + (view.compact ? ".mobile" : "") + ".layout.v1";
  const [layout, setLayout] = useState(() => readLayout(key, defaults));
  useLayoutEffect(() => {
    if (translation) setLayout(readLayout(key, defaults));
  }, [key, translation, defaults]);
  useLayoutEffect(() => {
    if (translation) {
      const owner = container.current;
      const resize = () =>
        setView({
          width: owner.clientWidth,
          height: owner.clientHeight,
          x: 0,
          y: 0,
          compact: matchMedia("(max-width: 759px)").matches,
        });
      const observer = new ResizeObserver(resize);
      observer.observe(owner);
      resize();
      return () => observer.disconnect();
    }
    const resize = () => setView(viewport());
    const vv = window.visualViewport;
    window.addEventListener("resize", resize);
    vv?.addEventListener("resize", resize);
    vv?.addEventListener("scroll", resize);
    return () => {
      window.removeEventListener("resize", resize);
      vv?.removeEventListener("resize", resize);
      vv?.removeEventListener("scroll", resize);
    };
  }, [container, translation]);
  useEffect(() => {
    if (!open && !translation) setPanel("");
  }, [open, setPanel, translation]);

  const {
    extra,
    canDock,
    dock,
    pad,
    width,
    height,
    minWidth,
    maxWidth,
    minHeight,
    maxHeight,
  } = translation
    ? translationSize({ view, layout, open })
    : noteSize({
        view,
        layout,
        directory,
        reading,
        wide,
        open,
        directoryWidth,
      });
  const x = clamp(
    layout.x ?? (directory ? pad : view.width - pad - width),
    pad,
    view.width - pad - width,
  );
  const y = clamp(
    layout.y ?? (directory ? pad : view.height - pad - height),
    pad,
    view.height - pad - height,
  );
  useLayoutEffect(() => {
    if (translation) return;
    const workspace = rail.current.parentElement;
    if (directory) {
      onDirectoryWidth(dock ? width : 0);
      if (dock) workspace.dataset.directoryDock = dock;
      return () => {
        delete workspace.dataset.directoryDock;
      };
    }
    if (!dock) return;
    workspace.dataset.chatDock = dock;
    workspace.style.setProperty(
      "--chat-extra",
      (reading && wide ? 0 : extra / 2) + "px",
    );
    return () => {
      delete workspace.dataset.chatDock;
      workspace.style.removeProperty("--chat-extra");
    };
  }, [
    dock,
    extra,
    reading,
    wide,
    directory,
    onDirectoryWidth,
    translation,
    directory ? width : 0,
  ]);

  const splitEdge = translation
    ? { left: "e", right: "w", bottom: "n" }[dock]
    : null;
  const side = splitEdge === "e" || splitEdge === "w";
  const resizeMode = dock === "bottom" ? "auto" : dock || "float";
  const dimensions = [
    ["width", "宽度", width, minWidth, maxWidth],
    ["height", "高度", height, minHeight, maxHeight],
  ].filter(([field]) => !splitEdge || field === (side ? "width" : "height"));

  function commit(next) {
    setLayout(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Session only. */
    }
  }
  function resizeTo(prop, value) {
    const size = splitEdge ? {} : { width, height };
    commit({ ...layout, mode: resizeMode, ...size, [prop]: value });
  }
  function splitKeys(e) {
    const [prop, , value, min, max] = dimensions[0];
    const step = e.shiftKey ? 64 : 16;
    const increase = side
      ? dock === "left"
        ? "ArrowRight"
        : "ArrowLeft"
      : "ArrowUp";
    const decrease = side
      ? dock === "left"
        ? "ArrowLeft"
        : "ArrowRight"
      : "ArrowDown";
    if (![increase, decrease, "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    resizeTo(
      prop,
      e.key === "Home"
        ? min
        : e.key === "End"
          ? max
          : clamp(value + (e.key === increase ? step : -step), min, max),
    );
  }
  function start(e, edge) {
    if (!open || !e.isPrimary || e.button !== 0 || gesture.current) return;
    e.preventDefault();
    rail.current.setPointerCapture(e.pointerId);
    const box = rail.current.getBoundingClientRect();
    const origin = container?.current?.getBoundingClientRect() ?? view;
    gesture.current = {
      id: e.pointerId,
      edge,
      mode: resizeMode,
      cx: e.clientX,
      cy: e.clientY,
      x: box.left - origin.x,
      y: box.top - origin.y,
      width,
      height:
        side && edge === "move"
          ? clamp(view.height * 0.78, minHeight, maxHeight)
          : height,
    };
  }
  function move(e) {
    const g = gesture.current;
    if (!g || e.pointerId !== g.id) return;
    const dx = e.clientX - g.cx,
      dy = e.clientY - g.cy;
    if (!g.next && Math.abs(dx) + Math.abs(dy) < 3) return;
    const next = {
      mode: g.mode,
      width: g.width,
      height: g.height,
      x: g.x,
      y: g.y,
    };
    if (g.edge === "move") {
      next.mode = "float";
      next.x = clamp(g.x + dx, pad, view.width - pad - g.width);
      next.y = clamp(g.y + dy, pad, view.height - pad - g.height);
    } else {
      if (g.edge.includes("w")) {
        next.width = clamp(
          g.width - dx,
          minWidth,
          dock ? maxWidth : g.width + g.x - pad,
        );
        next.x = g.x + g.width - next.width;
      }
      if (g.edge.includes("e"))
        next.width = clamp(
          g.width + dx,
          minWidth,
          dock ? maxWidth : view.width - g.x - pad,
        );
      if (g.edge.includes("n")) {
        next.height = clamp(
          g.height - dy,
          minHeight,
          dock ? maxHeight : g.height + g.y - pad,
        );
        next.y = g.y + g.height - next.height;
      }
      if (g.edge.includes("s"))
        next.height = clamp(
          g.height + dy,
          minHeight,
          dock ? maxHeight : view.height - g.y - pad,
        );
    }
    if (splitEdge && g.edge !== "move") {
      const field = side ? "width" : "height";
      g.next = { ...layout, mode: resizeMode, [field]: next[field] };
    } else g.next = next;
    setLayout(g.next);
  }
  function finish(e) {
    const g = gesture.current;
    if (g?.id !== e.pointerId) return;
    gesture.current = null;
    if (g.next) commit(g.next);
  }

  if (directory && !open)
    return (
      <aside ref={rail} className="directory-launcher">
        <button
          type="button"
          aria-label="展开目录"
          title="展开目录"
          onClick={() => setOpen(true)}
        >
          <BookOpenIcon size={24} />
        </button>
      </aside>
    );
  const toggle = (name) => setPanel(panel === name ? "" : name);
  let hint = "拖动标题可脱离正文，拖动边缘或角落可调整大小。";
  if (translation)
    hint = view.compact
      ? "拖动顶边调整高度，拖动标题可悬浮。"
      : "拖动分隔条调整宽度，拖动标题可悬浮。";
  else if (!canDock)
    hint =
      reading && directory
        ? "阅读模式下目录以悬浮窗打开。"
        : "屏幕较窄，暂用悬浮窗。加宽窗口后可左右嵌入。";
  const edges = splitEdge
    ? [splitEdge]
    : dock === "left"
      ? ["e", "s", "se"]
      : dock
        ? ["w", "s", "sw"]
        : ["n", "s", "w", "e", "nw", "ne", "sw", "se"];
  return (
    <aside
      ref={rail}
      className={
        railClass +
        " note-panel-rail " +
        (dock ? "docked" : open ? "floating" : "collapsed")
      }
      data-dock={dock || undefined}
      aria-label={label}
      style={
        open
          ? {
              width,
              height,
              ...(!dock && { left: view.x + x, top: view.y + y }),
            }
          : undefined
      }
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDown={(e) => {
        if (e.key === "Escape" && panel) {
          e.preventDefault();
          e.stopPropagation();
          setPanel("");
        }
      }}
    >
      <Card className={"note-panel " + card + (open ? " is-open" : "")}>
        <div className="note-chat-heading">
          {(open || !translation) && (
            <h2
              title={open ? "拖动标题可自由移动窗口" : undefined}
              onPointerDown={(e) => start(e, "move")}
            >
              {open ? <GripIcon size={18} /> : <MessagesIcon size={19} />}
              {title}
            </h2>
          )}
          {open && (
            <>
              {kind === "chat" && (
                <IconButton
                  label="对话列表"
                  active={panel === "history"}
                  onClick={() => toggle("history")}
                >
                  <ListIcon size={19} />
                </IconButton>
              )}
              <IconButton
                label={layoutLabel}
                active={panel === "layout"}
                onClick={() => toggle("layout")}
              >
                <SidebarIcon size={19} />
              </IconButton>
            </>
          )}
          {open ? (
            <IconButton label={"收起" + name} onClick={() => setOpen(false)}>
              <MinusIcon size={18} />
            </IconButton>
          ) : (
            <Button
              size="small"
              aria-expanded={false}
              aria-controls={panelID}
              onClick={() => setOpen(true)}
            >
              {"展开" + name}
            </Button>
          )}
          {translation && (
            <IconButton label="关闭译文" onClick={onClose}>
              <CloseIcon size={18} />
            </IconButton>
          )}
        </div>
        {panel === "layout" && (
          <section className="note-chat-drawer" aria-label={layoutLabel}>
            <h3>{layoutLabel}</h3>
            <div className="note-chat-placements">
              {Object.entries(
                translation && view.compact
                  ? { auto: "底部嵌入", float: "自由悬浮" }
                  : modes,
              ).map(([mode, name]) => (
                <button
                  key={mode}
                  type="button"
                  data-mode={mode}
                  aria-pressed={mode === layout.mode}
                  disabled={!canDock && ["left", "right"].includes(mode)}
                  onClick={() => {
                    commit(mode === "auto" ? defaults : { ...layout, mode });
                    setPanel("");
                  }}
                >
                  <span aria-hidden="true" />
                  {name}
                </button>
              ))}
            </div>
            <p className="muted">{hint}</p>
            {dimensions.map(([prop, label, value, min, max]) => (
              <label key={prop}>
                {label}
                <input
                  type="range"
                  aria-label={name + "窗口" + label}
                  value={value}
                  min={min}
                  max={max}
                  onChange={(e) => resizeTo(prop, Number(e.target.value))}
                />
                <output>{value} px</output>
              </label>
            ))}
            <Button
              size="small"
              onClick={() => {
                commit(defaults);
                setPanel("");
              }}
            >
              恢复默认布局
            </Button>
          </section>
        )}
        {panel === "history" && history}
        <div id={panelID} hidden={!open || Boolean(panel)}>
          {children}
        </div>
      </Card>
      {open &&
        edges.map((edge) => (
          <span
            key={edge}
            {...(splitEdge
              ? {
                  role: "separator",
                  tabIndex: 0,
                  "aria-label": side ? "调整译文宽度" : "调整译文高度",
                  "aria-orientation": side ? "vertical" : "horizontal",
                  "aria-controls": panelID,
                  "aria-valuenow": dimensions[0][2],
                  "aria-valuemin": dimensions[0][3],
                  "aria-valuemax": dimensions[0][4],
                  onKeyDown: splitKeys,
                  title: side ? "左右拖动调整译文宽度" : "上下拖动调整译文高度",
                }
              : { "aria-hidden": true })}
            data-edge={edge}
            className={"note-window-handle note-" + kind + "-handle"}
            style={{
              cursor: splitEdge
                ? side
                  ? "ew-resize"
                  : "ns-resize"
                : edge + "-resize",
            }}
            onPointerDown={(e) => start(e, edge)}
          />
        ))}
    </aside>
  );
}
