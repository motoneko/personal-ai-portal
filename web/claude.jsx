import ContextScroll from "./claude-context.jsx";
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, Card, Tag } from "animal-island-ui";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import "./claude.css";
import { createClaudeTransport } from "./claude-transport.mjs";
import { readAPIResponse } from "./api-response.js";
import {
  AppearanceSettings,
  appearanceKey,
  fonts,
  readAppearance,
  terminalTheme,
} from "./claude-appearance.jsx";
import { ConnectionQuality } from "./claude-quality.jsx";
import ClaudeFiles from "./claude-files.jsx";
import { TerminalCopy } from "./claude-copy.jsx";
import { useTerminalFullscreen } from "./claude-fullscreen.js";

import ClaudeSharing from "./claude-sharing.jsx";

export function TerminalView({
  api,
  terminal,
  onFinished,
  onError,
  reconnectSignal,
  guest = false,
  readOnly = false,
}) {
  const endpoint = guest
    ? location.pathname + "api"
    : "/portal-api/claude/terminals/" + terminal.id;
  const container = useRef(),
    surface = useRef(),
    xterm = useRef(),
    sendRef = useRef(),
    copyRef = useRef(),
    historyFrame = useRef(),
    transportRef = useRef(),
    previousReconnect = useRef(reconnectSignal),
    applyAppearance = useRef(),
    resizeRef = useRef(),
    [ended, setEnded] = useState(false),
    [connected, setConnected] = useState(false),
    [quality, setQuality] = useState({
      phase: "connecting",
      latency: null,
      loss: null,
      samples: 0,
    }),
    [connectionStatus, setConnectionStatus] = useState("正在连接终端…"),
    [inputNotice, setInputNotice] = useState(""),
    [draft, setDraft] = useState(""),
    [appearance, setAppearance] = useState(readAppearance),
    [settingsOpen, setSettingsOpen] = useState(false),
    [toolsOpen, setToolsOpen] = useState(false);
  const { anchor, host, full, mode, toggle } = useTerminalFullscreen();
  const appearanceRef = useRef(appearance);
  appearanceRef.current = appearance;
  const callbacks = useRef({ onFinished, onError });
  callbacks.current = { onFinished, onError };
  useEffect(() => {
    try {
      localStorage.setItem(appearanceKey, JSON.stringify(appearance));
    } catch {}
    applyAppearance.current?.();
    resizeRef.current?.();
  }, [appearance]);
  useEffect(() => {
    const sync = (event) => {
      if (event.key === appearanceKey || event.key === null)
        setAppearance(readAppearance());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  useEffect(() => {
    if (previousReconnect.current !== reconnectSignal) {
      previousReconnect.current = reconnectSignal;
      transportRef.current?.wake(true);
    }
  }, [reconnectSignal]);
  useEffect(() => {
    let disposed = false,
      resizeTimer,
      transport;
    setEnded(false);
    setConnected(false);
    setDraft("");
    const term = new Terminal({
      fontSize: 15,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      cursorBlink: true,
      scrollback: 1500,
      macOptionClickForcesSelection: true,
      overviewRuler: { width: 18 },
      allowProposedApi: false,
      linkHandler: {
        activate: (_event, uri) => {
          if (/^https?:\/\//i.test(uri))
            window.open(uri, "_blank", "noopener,noreferrer");
        },
      },
    });
    term.attachCustomKeyEventHandler((event) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "c" &&
        term.hasSelection()
      ) {
        if (event.type === "keydown") {
          event.preventDefault();
          void copyRef.current?.("selection");
        }
        return false;
      }
      return true;
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (/^https?:\/\//i.test(uri))
          window.open(uri, "_blank", "noopener,noreferrer");
      }),
    );
    term.open(surface.current);
    xterm.current = term;
    const theme = () => {
      const a = appearanceRef.current;
      const palette = terminalTheme(a.theme);
      term.options.theme = palette;
      host.style.setProperty(
        "--claude-selection-bg",
        palette.selectionBackground,
      );
      host.style.setProperty(
        "--claude-selection-ink",
        palette.selectionForeground,
      );
      container.current.style.setProperty("--context-ink", palette.foreground);
      container.current.style.setProperty("--terminal-bg", palette.background);
      container.current.style.setProperty("--context-accent", palette.cursor);
      term.options.fontFamily = fonts[a.font];
      term.options.fontSize = a.fontSize;
      term.options.lineHeight = a.lineHeight;
      term.options.cursorStyle = a.cursor;
      term.options.cursorBlink = a.blink;
      term.options.minimumContrastRatio = 4.5;
      container.current.style.backgroundColor = palette.background;
      container.current.style.setProperty(
        "--claude-scroll-track",
        palette.foreground + "12",
      );
      container.current.dataset.terminalTheme = a.theme;
      container.current.dataset.cursor = a.cursor;
    };
    applyAppearance.current = theme;
    theme();
    const observer = new MutationObserver(theme);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-portal-theme"],
    });
    const send = (data) =>
      (!readOnly && transport?.send(data)) || Promise.resolve(false);
    sendRef.current = send;
    const input = term.onData(send);
    let lastCols = 0,
      lastRows = 0;
    const resize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (disposed) return;
        fit.fit();
        const cols = Math.min(300, Math.max(20, term.cols));
        const rows = Math.min(100, Math.max(5, term.rows));
        if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
        if (
          !term.options.disableStdin &&
          (cols !== lastCols || rows !== lastRows)
        ) {
          transport?.resize(cols, rows);
          lastCols = cols;
          lastRows = rows;
        }
      }, 50);
    };
    resizeRef.current = resize;
    const sizes = new ResizeObserver(resize);
    sizes.observe(container.current);
    fit.fit();
    resize();
    term.options.disableStdin = true;
    transport = transportRef.current = createClaudeTransport({
      url: (cursor) =>
        `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${endpoint}/socket?cursor=${cursor}`,
      connected: (value) => {
        if (!disposed) {
          setConnected(value);
          term.options.disableStdin = !value || readOnly;
          if (value) resize();
        }
      },
      quality: (value) => {
        if (!disposed) setQuality(value);
      },
      isVisible: () => !document.hidden,
      status: (message) => {
        if (!disposed) setConnectionStatus(message);
      },
      notice: (message) => {
        if (!disposed) setInputNotice(message);
      },
      error: (message) => {
        if (!disposed) callbacks.current.onError(message);
      },
      expired: () => window.dispatchEvent(new Event("portal-session-expired")),
      check: async (cursor, signal) => {
        const response = await fetch(`${endpoint}/output?cursor=${cursor}`, {
          signal,
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        });
        try {
          return await readAPIResponse(response, () =>
            window.dispatchEvent(new Event("portal-session-expired")),
          );
        } catch (error) {
          error.status = response.status;
          throw error;
        }
      },
      output: async (out) => {
        if (disposed) return;
        if (out.reset) {
          term.reset();
          term.resize(out.cols, out.rows);
          lastCols = 0;
          lastRows = 0;
        }
        if (out.data) await new Promise((done) => term.write(out.data, done));
        if (disposed) return;
        if (out.data || out.reset) historyFrame.current?.(term, out.reset);
        setEnded(out.exited);
        if (out.exited) {
          term.options.disableStdin = true;
          if (terminal.kind === "login") term.reset();
          callbacks.current.onFinished();
        }
      },
    });
    const wake = () => {
      if (!document.hidden) {
        transport.wake();
        resize();
      } else transport.suspend();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("pageshow", wake);
    window.visualViewport?.addEventListener("resize", resize);
    return () => {
      disposed = true;
      transport.close();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("pageshow", wake);
      window.visualViewport?.removeEventListener("resize", resize);
      clearTimeout(resizeTimer);
      observer.disconnect();
      sizes.disconnect();
      input.dispose();
      term.dispose();
      xterm.current = null;
      sendRef.current = null;
      transportRef.current = null;
      applyAppearance.current = null;
      resizeRef.current = null;
    };
  }, [api, terminal.id, endpoint, readOnly]);
  const key = (data) => {
    sendRef.current?.(data);
    xterm.current?.focus();
  };
  return (
    <div ref={anchor} className="claude-terminal-anchor">
      {createPortal(
        <div
          className={
            "claude-console" + (full && !toolsOpen ? " is-focused" : "")
          }
        >
          <div className="claude-console-toolbar">
            <div className="claude-terminal-heading">
              <span className="claude-console-title">
                {terminal.kind === "login" ? "Claude 登录终端" : "Claude 终端"}
              </span>
              <ConnectionQuality value={quality} />
            </div>
            <div className="claude-console-actions">
              <TerminalCopy
                api={!guest && terminal.kind === "session" ? api : null}
                terminal={xterm}
                shortcut={copyRef}
                container={container}
                connected={connected && !ended && !readOnly}
                fullscreen={full}
                toggleFullscreen={() => toggle(full ? mode : "web")}
                interrupt={() => key("\x03")}
              />
              {full && !readOnly && (
                <Button
                  size="small"
                  aria-pressed={toolsOpen}
                  onClick={() => setToolsOpen(!toolsOpen)}
                >
                  {toolsOpen ? "收起输入工具" : "输入工具"}
                </Button>
              )}
              <Button
                size="small"
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen(!settingsOpen)}
              >
                显示设置
              </Button>
              {(!full || mode === "web") && (
                <Button
                  size="small"
                  data-terminal-fullscreen="web"
                  title="铺满网页，保留浏览器标签栏和地址栏"
                  aria-pressed={full && mode === "web"}
                  onClick={() => toggle("web")}
                >
                  {full ? "退出网页全屏" : "网页全屏"}
                </Button>
              )}
              {(!full || mode === "native") && (
                <Button
                  size="small"
                  data-terminal-fullscreen="native"
                  title="进入浏览器原生全屏"
                  aria-pressed={full && mode === "native"}
                  onClick={() => toggle("native")}
                >
                  {full ? "退出终端全屏" : "终端全屏"}
                </Button>
              )}
            </div>
          </div>
          {settingsOpen && (
            <AppearanceSettings value={appearance} onChange={setAppearance} />
          )}
          <div className="claude-terminal-status" role="status">
            {ended
              ? "终端已结束 · 会话可重新打开"
              : connected
                ? readOnly
                  ? "已连接 · 仅查看"
                  : "已连接 · 输入将发送到服务器上的 Claude"
                : connectionStatus || "正在连接终端…"}
          </div>
          {inputNotice && (
            <div className="claude-input-notice" role="alert">
              <span>{inputNotice}</span>
              <Button size="small" onClick={() => setInputNotice("")}>
                知道了
              </Button>
            </div>
          )}
          <div
            ref={container}
            className="claude-terminal"
            aria-label="Claude 官方交互终端"
          >
            <ContextScroll
              id={terminal.kind === "session" ? terminal.id : null}
              api={api}
              historyFrame={historyFrame}
              terminal={xterm}
              appearance={appearance}
            >
              <div className="claude-live-screen" ref={surface} />
            </ContextScroll>
          </div>
          {!readOnly && (
            <div className="claude-input-tools">
              <div className="claude-keybar" aria-label="终端快捷键">
                {[
                  ["Enter", "\r"],
                  ["Esc", "\x1b"],
                  ["Tab", "\t"],
                  ["Shift Tab", "\x1b[Z"],
                  ["↑", "\x1b[A"],
                  ["↓", "\x1b[B"],
                  ["←", "\x1b[D"],
                  ["→", "\x1b[C"],
                  ["中断", "\x03"],
                ].map(([label, data]) => (
                  <Button
                    key={label}
                    size="small"
                    disabled={ended || !connected}
                    onClick={() => key(data)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <form
                className="claude-compose"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!draft.trim()) return;
                  const ok = await sendRef.current?.(
                    xterm.current?.modes.bracketedPasteMode
                      ? "\x1b[200~" +
                          draft.replace(/\r?\n/g, "\r") +
                          "\x1b[201~"
                      : draft.replace(/[\r\n]/g, ""),
                  );
                  if (ok) {
                    setDraft("");
                    xterm.current?.focus();
                  }
                }}
              >
                <label className="sr-only" htmlFor="claude-draft">
                  终端输入
                </label>
                <textarea
                  id="claude-draft"
                  rows="2"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    terminal.kind === "login"
                      ? "可在这里粘贴官方登录页提供的授权码"
                      : "输入问题或 /model 等命令；填入后按 Enter 提交"
                  }
                  disabled={ended || !connected}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                />
                <Button
                  htmlType="submit"
                  disabled={ended || !connected || !draft.trim()}
                >
                  填入终端
                </Button>
              </form>
              <small className="muted">
                填入后用 Enter 确认；方向键选择，Esc
                返回。也可直接点击终端输入。
              </small>
            </div>
          )}
        </div>,
        host,
      )}
    </div>
  );
}
export default function Claude({ api }) {
  const [sharing, setSharing] = useState(null);
  const [fileProject, setFileProject] = useState(null);
  const [status, setStatus] = useState(null),
    [projects, setProjects] = useState([]),
    [expanded, setExpanded] = useState(""),
    [sessions, setSessions] = useState([]),
    [more, setMore] = useState(false),
    [archive, setArchive] = useState(false),
    [terminal, setTerminal] = useState(null),
    [reconnect, setReconnect] = useState(0),
    [terminalEpoch, setTerminalEpoch] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [name, setName] = useState(""),
    [sessionName, setSessionName] = useState(""),
    [full, setFull] = useState(false),
    [showProjects, setShowProjects] = useState(true),
    [selected, setSelected] = useState(null);
  const finishedRef = useRef(false);
  const terminalRef = useRef(terminal);
  terminalRef.current = terminal;
  const post = (path, body = {}) =>
    api("claude/" + path, { method: "POST", body });
  // A guest can resume a stopped session, even with the same terminal ID.
  // Reopen the transport once, keeping the last screen until there is a new PTY.
  function followActive(active) {
    if (!active || (terminalRef.current && !finishedRef.current)) return;
    if (finishedRef.current) setTerminalEpoch((n) => n + 1);
    finishedRef.current = false;
    terminalRef.current = active;
    setTerminal(active);
    setSelected((s) => (s?.id === active.id ? s : null));
  }
  const loadStatus = async () => {
    const s = await api("claude/status");
    setStatus(s);
    followActive(s.active);
    return s;
  };
  const loadProjects = async () =>
    setProjects((await api("claude/projects")).projects);
  const loadSessions = async (
    id = expanded,
    offset = 0,
    archived = archive,
  ) => {
    if (!id) return;
    const s = await api(
      `claude/sessions?project=${id}&offset=${offset}&archived=${archived ? 1 : 0}`,
    );
    setSessions((old) => (offset ? [...old, ...s.sessions] : s.sessions));
    setMore(s.more);
  };
  async function action(fn) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let disposed = false,
      timer;
    async function refresh() {
      try {
        const s = await api("claude/status");
        if (disposed) return;
        setStatus(s);
        followActive(s.active);
      } catch (e) {
        if (!disposed) setError(e.message);
      }
      if (!disposed) timer = setTimeout(refresh, 5000);
    }
    refresh();
    loadProjects().catch((e) => setError(e.message));
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [api]);
  useEffect(() => {
    let live = true;
    setSessions([]);
    setMore(false);
    if (expanded)
      api(`claude/sessions?project=${expanded}&archived=${archive ? 1 : 0}`)
        .then((s) => {
          if (live) {
            setSessions(s.sessions);
            setMore(s.more);
          }
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    return () => {
      live = false;
    };
  }, [expanded, archive, api]);
  useEffect(() => {
    document.documentElement.classList.toggle("claude-fullscreen", full);
    const escape = (e) => {
      if (
        e.key === "Escape" &&
        e.target.tagName !== "TEXTAREA" &&
        e.target.tagName !== "INPUT"
      )
        setFull(false);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.documentElement.classList.remove("claude-fullscreen");
      document.removeEventListener("keydown", escape);
    };
  }, [full]);
  async function open(s) {
    await action(async () => {
      const t = await post(`sessions/${s.id}/start`);
      finishedRef.current = false;
      terminalRef.current = t;
      setTerminal(t);
      setTerminalEpoch((n) => n + 1);
      setSelected(s);
      await loadStatus();
      if (innerWidth < 760) setShowProjects(false);
    });
  }
  return (
    <section className="claude-workspace" aria-label="Claude 遥控台">
      <div className="claude-heading">
        <div>
          <span className="eyebrow">CLOUD WORKSPACE</span>
          <h1>Claude 遥控台</h1>
          <p className="muted">项目留在小岛，灵感随时继续。</p>
        </div>
        <div className="claude-actions">
          <Tag color="app-orange">VPS 执行</Tag>
          <Button size="small" onClick={() => setSharing({})}>
            分享管理
          </Button>
          <Button
            size="small"
            disabled={!projects.length}
            onClick={() =>
              setFileProject(
                fileProject === null
                  ? selected?.project || expanded || projects[0]?.id
                  : null,
              )
            }
          >
            项目文件
          </Button>
          <Button size="small" onClick={() => setShowProjects(!showProjects)}>
            {showProjects ? "收起项目" : "展开项目"}
          </Button>
          <Button
            size="small"
            aria-pressed={full}
            onClick={() => setFull(!full)}
          >
            {full ? "退出全屏" : "全屏"}
          </Button>
        </div>
      </div>
      {error && (
        <div className="claude-error" role="alert">
          {error}
          <Button
            size="small"
            onClick={() =>
              action(async () => {
                await loadStatus();
                await loadProjects();
                setReconnect((n) => n + 1);
              })
            }
          >
            重新连接
          </Button>
        </div>
      )}
      {sharing && (
        <ClaudeSharing
          api={api}
          target={sharing}
          close={() => setSharing(null)}
        />
      )}
      {fileProject !== null && (
        <ClaudeFiles
          key={fileProject}
          api={api}
          projects={projects}
          initialProject={fileProject}
          onClose={() => setFileProject(null)}
        />
      )}
      <div className="claude-account">
        <span>
          {status?.auth.loggedIn
            ? "已登录 Claude 官方账号"
            : status
              ? "尚未登录 Claude 官方账号"
              : "正在检查执行环境…"}
        </span>
        <div className="claude-actions">
          <Button
            size="small"
            disabled={busy || !!status?.active}
            onClick={() =>
              action(async () => {
                const login = await post("auth/login");
                finishedRef.current = false;
                terminalRef.current = login;
                setTerminal(login);
                setSelected(null);
                await loadStatus();
              })
            }
          >
            {status?.auth.loggedIn ? "重新登录" : "登录 Claude"}
          </Button>
          <Button
            size="small"
            disabled={busy || !!status?.active}
            onClick={() =>
              action(async () => {
                await post("auth/refresh");
                await loadStatus();
              })
            }
          >
            刷新登录状态
          </Button>
          {status?.auth.loggedIn && (
            <Button
              size="small"
              disabled={busy || !!status?.active}
              onClick={() =>
                action(async () => {
                  if (
                    !window.confirm(
                      "退出 VPS 上的 Claude 账号？项目与会话仍会保留。",
                    )
                  )
                    return;
                  await post("auth/logout");
                  await loadStatus();
                })
              }
            >
              退出 Claude
            </Button>
          )}
        </div>
      </div>
      <div
        className={
          "claude-layout" + (showProjects ? "" : " claude-layout-wide")
        }
      >
        {showProjects && (
          <Card className="claude-projects">
            <h2>我的项目</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                action(async () => {
                  const p = await post("projects", { name });
                  setName("");
                  setExpanded(p.id);
                  await loadProjects();
                });
              }}
            >
              <input
                aria-label="新项目名称"
                placeholder="项目名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={100}
              />
              <Button
                htmlType="submit"
                size="small"
                disabled={busy || !name.trim()}
              >
                新建项目
              </Button>
            </form>
            <label className="claude-archive">
              <input
                type="checkbox"
                checked={archive}
                disabled={busy}
                onChange={(e) => setArchive(e.target.checked)}
              />{" "}
              查看归档会话
            </label>
            {projects.length === 0 && (
              <p className="muted">新建一个项目，开始你的云端工作区。</p>
            )}
            {projects.map((p) => (
              <div className="claude-project" key={p.id}>
                <button
                  className="claude-project-toggle"
                  disabled={busy}
                  aria-expanded={expanded === p.id}
                  onClick={() => {
                    setExpanded(expanded === p.id ? "" : p.id);
                    setSessionName("");
                  }}
                >
                  <span>
                    {expanded === p.id ? "▾" : "▸"} {p.name}
                  </span>
                </button>
                {expanded === p.id && (
                  <div className="claude-session-list">
                    <Button size="small" onClick={() => setFileProject(p.id)}>
                      查看项目文件
                    </Button>
                    {!archive && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          action(async () => {
                            const s = await post("sessions", {
                              project: p.id,
                              name: sessionName || "新会话",
                            });
                            setSessionName("");
                            await loadSessions();
                            await open(s);
                          });
                        }}
                      >
                        <input
                          aria-label="新会话名称"
                          placeholder="会话名称（可选）"
                          value={sessionName}
                          onChange={(e) => setSessionName(e.target.value)}
                          maxLength={100}
                        />
                        <Button htmlType="submit" size="small" disabled={busy}>
                          新建会话
                        </Button>
                      </form>
                    )}
                    {sessions.map((s, index) => (
                      <div
                        className={
                          "claude-session" +
                          (terminal?.id === s.id ? " is-selected" : "")
                        }
                        key={s.id}
                      >
                        <button
                          disabled={busy || archive}
                          onClick={() => open(s)}
                        >
                          <strong>{s.name}</strong>
                          <small>
                            {new Date(s.updated).toLocaleString()}{" "}
                            {status?.active?.id === s.id ? "· 运行中" : ""}
                          </small>
                        </button>
                        <div className="claude-session-actions">
                          {!archive && (
                            <Button
                              size="small"
                              disabled={busy}
                              onClick={() =>
                                setSharing({
                                  ...s,
                                  project: p.id,
                                  offset: index,
                                })
                              }
                            >
                              分享
                            </Button>
                          )}
                          <Button
                            size="small"
                            disabled={busy}
                            onClick={() =>
                              action(async () => {
                                const value = window.prompt("会话名称", s.name);
                                if (value) {
                                  await post(`sessions/${s.id}/rename`, {
                                    name: value,
                                  });
                                  await loadSessions();
                                }
                              })
                            }
                          >
                            重命名
                          </Button>
                          <Button
                            size="small"
                            disabled={busy || status?.active?.id === s.id}
                            onClick={() =>
                              action(async () => {
                                await post(`sessions/${s.id}/archive`, {
                                  archived: !archive,
                                });
                                await loadSessions();
                              })
                            }
                          >
                            {archive ? "恢复" : "归档"}
                          </Button>
                        </div>
                      </div>
                    ))}
                    {sessions.length === 0 && (
                      <p className="muted">
                        {archive ? "没有归档会话" : "还没有会话"}
                      </p>
                    )}
                    {more && (
                      <Button
                        size="small"
                        disabled={busy}
                        onClick={() =>
                          action(() => loadSessions(p.id, sessions.length))
                        }
                      >
                        加载更多
                      </Button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </Card>
        )}
        <Card className="claude-stage">
          <div className="claude-stage-heading">
            <h2>
              {terminal?.kind === "login"
                ? "官方账号登录"
                : selected?.name || "Claude 工作区"}
            </h2>
            {terminal?.kind === "session" && (
              <Button
                size="small"
                disabled={busy}
                onClick={() =>
                  setSharing({
                    id: terminal.id,
                    name:
                      selected?.id === terminal.id ? selected.name : "当前会话",
                    project:
                      selected?.id === terminal.id
                        ? selected.project
                        : undefined,
                    offset: Math.max(
                      0,
                      sessions.findIndex((s) => s.id === terminal.id),
                    ),
                  })
                }
              >
                分享会话
              </Button>
            )}
            {terminal && (
              <Button
                size="small"
                disabled={busy || status?.active?.id !== terminal.id}
                onClick={() =>
                  action(async () => {
                    if (
                      !window.confirm(
                        "结束当前终端？正在执行的任务将中断，已保存会话可以继续。",
                      )
                    )
                      return;
                    await post(`terminals/${terminal.id}/stop`);
                  })
                }
              >
                结束终端
              </Button>
            )}
          </div>
          {terminal?.kind === "login" && (
            <p className="claude-login-help">
              打开下方终端中的官方登录链接，完成授权后将官方页面提供的授权码粘贴回来并按
              Enter。登录过程不会写入栖站日志。
            </p>
          )}
          {terminal ? (
            <TerminalView
              key={terminal.id + ":" + terminalEpoch}
              reconnectSignal={reconnect}
              api={api}
              terminal={terminal}
              onError={setError}
              onFinished={() => {
                finishedRef.current = true;
                loadStatus().catch((e) => setError(e.message));
                loadSessions().catch((e) => setError(e.message));
              }}
            />
          ) : (
            <div className="claude-empty">
              <span>✦</span>
              <h3>把下一件事，交给 Claude</h3>
              <p>
                先登录官方账号，再创建项目和会话。这里保留 Claude
                原生的提问、权限确认与执行过程。
              </p>
              <p className="muted">
                使用 /model 切换模型，/help
                查看命令。关闭页面后任务继续运行，回来即可重连。
              </p>
            </div>
          )}
        </Card>
      </div>
      <p className="claude-footnote muted">
        项目文件独立保存。当前服务器同时运行一个终端；结束后可切换项目或继续历史会话。
      </p>
    </section>
  );
}
