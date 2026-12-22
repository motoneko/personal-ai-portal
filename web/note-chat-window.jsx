import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Card } from "animal-island-ui";
import {
  GripIcon,
  BookOpenIcon,
  ListIcon,
  MinusIcon,
  SidebarIcon,
  MessagesIcon,
} from "naive-icons";

const directoryDefaults = { mode: "auto", width: 280, height: 700 };
const chatDefaults = { mode: "auto", width: 520, height: 700 };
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
  children,
}) {
  const rail = useRef(null),
    gesture = useRef(null);
  const directory = Boolean(onDirectoryWidth);
  const defaults = directory ? directoryDefaults : chatDefaults;
  const key = directory
    ? "portal.notes.directory.layout.v1"
    : "portal.notes.chat.layout.v1";
  const panelID = directory ? "note-directory-panel" : "note-chat-panel";
  const [layout, setLayout] = useState(() => readLayout(key, defaults));
  const [view, setView] = useState(viewport);
  useEffect(() => {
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
  }, []);
  useEffect(() => {
    if (!open) setPanel("");
  }, [open, setPanel]);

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
    directory ? width : 0,
  ]);

  function commit(next) {
    setLayout(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      /* Session only. */
    }
  }
  function start(e, edge) {
    if (!open || !e.isPrimary || e.button !== 0 || gesture.current) return;
    e.preventDefault();
    rail.current.setPointerCapture(e.pointerId);
    const box = rail.current.getBoundingClientRect();
    gesture.current = {
      id: e.pointerId,
      edge,
      mode: dock || "float",
      cx: e.clientX,
      cy: e.clientY,
      x: box.left - view.x,
      y: box.top - view.y,
      width,
      height,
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
        next.height = clamp(g.height - dy, minHeight, g.height + g.y - pad);
        next.y = g.y + g.height - next.height;
      }
      if (g.edge.includes("s"))
        next.height = clamp(
          g.height + dy,
          minHeight,
          dock ? maxHeight : view.height - g.y - pad,
        );
    }
    g.next = next;
    setLayout(next);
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
  const edges =
    dock === "left"
      ? ["e", "s", "se"]
      : dock
        ? ["w", "s", "sw"]
        : ["n", "s", "w", "e", "nw", "ne", "sw", "se"];
  return (
    <aside
      ref={rail}
      className={
        (directory
          ? "notes-directory note-panel-rail "
          : "note-chat-rail note-panel-rail ") +
        (dock ? "docked" : open ? "floating" : "collapsed")
      }
      aria-label={directory ? "笔记目录" : "笔记助手"}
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
          e.stopPropagation();
          setPanel("");
        }
      }}
    >
      <Card
        className={
          (directory
            ? "note-panel note-directory-card"
            : "note-panel note-chat") + (open ? " is-open" : "")
        }
      >
        <div className="note-chat-heading">
          <h2
            title={open ? "拖动标题可自由移动窗口" : undefined}
            onPointerDown={(e) => start(e, "move")}
          >
            {open ? <GripIcon size={18} /> : <MessagesIcon size={19} />}
            {directory ? "笔记目录" : "问问这篇笔记"}
          </h2>
          {open && (
            <>
              {!directory && (
                <IconButton
                  label="对话列表"
                  active={panel === "history"}
                  onClick={() => toggle("history")}
                >
                  <ListIcon size={19} />
                </IconButton>
              )}
              <IconButton
                label={directory ? "目录布局" : "窗口布局"}
                active={panel === "layout"}
                onClick={() => toggle("layout")}
              >
                <SidebarIcon size={19} />
              </IconButton>
            </>
          )}
          {open ? (
            <IconButton
              label={directory ? "收起目录" : "收起聊天"}
              onClick={() => setOpen(false)}
            >
              <MinusIcon size={18} />
            </IconButton>
          ) : (
            <Button
              size="small"
              aria-expanded={false}
              aria-controls="note-chat-panel"
              onClick={() => setOpen(true)}
            >
              展开聊天
            </Button>
          )}
        </div>
        {panel === "layout" && (
          <section
            className="note-chat-drawer"
            aria-label={directory ? "目录布局" : "窗口布局"}
          >
            <h3>{directory ? "目录布局" : "窗口布局"}</h3>
            <div className="note-chat-placements">
              {Object.entries(modes).map(([mode, name]) => (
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
            <p className="muted">
              {canDock
                ? "拖动标题可脱离正文，拖动边缘或角落可调整大小。"
                : reading && directory
                  ? "阅读模式下目录以悬浮窗打开。"
                  : "屏幕较窄，暂用悬浮窗。加宽窗口后可左右嵌入。"}
            </p>
            {[
              ["width", "宽度", width, minWidth, maxWidth],
              ["height", "高度", height, minHeight, maxHeight],
            ].map(([prop, label, value, min, max]) => (
              <label key={prop}>
                {label}
                <input
                  type="range"
                  aria-label={(directory ? "目录窗口" : "聊天窗口") + label}
                  value={value}
                  min={min}
                  max={max}
                  onChange={(e) =>
                    commit({
                      ...layout,
                      mode: dock || "float",
                      width,
                      height,
                      [prop]: Number(e.target.value),
                    })
                  }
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
            aria-hidden="true"
            data-edge={edge}
            className={
              directory
                ? "note-window-handle note-directory-handle"
                : "note-window-handle note-chat-handle"
            }
            style={{ cursor: edge + "-resize" }}
            onPointerDown={(e) => start(e, edge)}
          />
        ))}
    </aside>
  );
}
