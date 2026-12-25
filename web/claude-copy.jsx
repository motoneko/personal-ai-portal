import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "animal-island-ui";
import { MenuGroups, MenuItem, MenuIcon } from "./claude-menu.jsx";
import { TerminalTranslation } from "./claude-translation.jsx";
import {
  bindTerminalMouse,
  terminalText,
  writeClipboard,
  findTerminalText,
} from "./claude-copy.mjs";

// Saved history uses a DOM selection. Never fall back to a different, hidden
// xterm selection or to text selected elsewhere on the page.
function selectedText(container, terminal, target) {
  const history = container.current?.querySelector(".context-body");
  if (!history || target?.closest(".claude-live-screen"))
    return terminal.current?.getSelection() || "";
  const range = window.getSelection();
  if (
    range &&
    !range.isCollapsed &&
    history.contains(range.anchorNode) &&
    history.contains(range.focusNode)
  )
    return range.toString();
  return target ? "" : terminal.current?.getSelection() || "";
}

export function TerminalCopy({
  api,
  terminal,
  shortcut,
  container,
  connected,
  toggleFullscreen,
  fullscreen,
  interrupt,
}) {
  const [open, setOpen] = useState(false),
    [selection, setSelection] = useState(null),
    [translation, setTranslation] = useState(null),
    [message, setMessage] = useState(""),
    [manual, setManual] = useState(""),
    [position, setPosition] = useState(null),
    [pasteInput, setPasteInput] = useState(null),
    [search, setSearch] = useState(null);
  const menu = useRef(),
    searchPosition = useRef(-1);
  const generation = useRef(0);
  function close() {
    generation.current++;
    setOpen(false);
    setPosition(null);
    setPasteInput(null);
    setSearch(null);
    setSelection(null);
    setTranslation(null);
    setManual("");
    setMessage("");
  }
  async function copy(scope) {
    const text =
      scope === "selection"
        ? (selection ?? selectedText(container, terminal))
        : terminalText(terminal.current, scope);
    const current = ++generation.current;
    setOpen(true);
    setPosition((previous) => {
      if (previous) return previous;
      const box = container.current?.getBoundingClientRect();
      return { left: (box?.left || 0) + 12, top: (box?.top || 0) + 12 };
    });
    setManual("");
    if (!text) {
      setMessage(scope === "selection" ? "请先选中终端文字" : "暂无可复制内容");
      return;
    }
    setMessage("正在复制…");
    const copied = await writeClipboard(text);
    if (current !== generation.current) return;
    setMessage(copied ? "已复制" : "浏览器未允许自动复制，请选中下方文字复制");
    if (!copied) setManual(text);
  }
  useEffect(() => {
    shortcut.current = copy;

    return () => {
      generation.current++;
      shortcut.current = null;
    };
  }, [terminal, shortcut, selection]);
  function find(backwards = false) {
    const found = findTerminalText(
      terminal.current,
      search,
      searchPosition.current,
      backwards,
    );
    if (found) {
      searchPosition.current = found.start;
      setSelection(terminal.current.getSelection());
      setMessage("匹配 " + found.index + " / " + found.total);
    } else setMessage("当前浏览器保留的历史中未找到");
  }
  function exportText() {
    const text = terminalText(terminal.current, "all");
    if (!text) {
      setMessage("暂无可导出内容");
      return;
    }
    const url = URL.createObjectURL(
      new Blob([text], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download =
      "claude-terminal-" +
      new Date().toISOString().replace(/[:.]/g, "-") +
      ".txt";
    (document.fullscreenElement || document.body).appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setMessage("终端文字记录已交给浏览器下载");
  }
  function act(action) {
    action();
    close();
    terminal.current?.focus();
  }
  function goToEdge(latest) {
    const timeline = container.current?.querySelector(
      ".claude-timeline.has-context",
    );
    if (!timeline) {
      act(() =>
        latest
          ? terminal.current?.scrollToBottom()
          : terminal.current?.scrollToTop(),
      );
      return;
    }
    close();
    timeline.scrollTop = latest ? timeline.scrollHeight : 0;
    if (latest) terminal.current?.focus();
  }
  function insert(text) {
    if (!connected || terminal.current?.options.disableStdin) {
      setMessage("终端尚未连接，请恢复连接后粘贴");
      return;
    }
    terminal.current?.paste(text);
    close();
    terminal.current?.focus();
  }
  async function paste() {
    const current = ++generation.current;
    try {
      const text = await navigator.clipboard.readText();
      if (current === generation.current) insert(text);
    } catch {
      if (current !== generation.current) return;
      setPasteInput("");
      setMessage("浏览器未允许读取剪贴板，请粘贴到下方，再点“粘贴到终端”。");
    }
  }
  useEffect(() => {
    const target = container.current;
    if (!target) return;
    const disposeMouse = bindTerminalMouse(target, terminal);
    // WebKit may clear a DOM selection between right-button down and contextmenu.
    let pressed = null;
    const remember = (event) => {
      pressed =
        event.button === 2
          ? selectedText(container, terminal, event.target)
          : null;
    };
    const context = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      generation.current++;
      setSelection(pressed || selectedText(container, terminal, event.target));
      pressed = null;
      setTranslation(null);
      setManual("");
      setPasteInput(null);
      setSearch(null);
      setMessage("");
      setPosition({ left: event.clientX, top: event.clientY });
      setOpen(true);
    };
    target.addEventListener("pointerdown", remember, true);
    target.addEventListener("contextmenu", context, true);
    return () => {
      disposeMouse();
      target.removeEventListener("pointerdown", remember, true);
      target.removeEventListener("contextmenu", context, true);
    };
  }, [container, terminal]);
  useLayoutEffect(() => {
    if (!open || !position || !menu.current) return;
    const fit = () => {
      const rect = menu.current?.getBoundingClientRect();
      if (!rect) return;
      const left = Math.max(
        8,
        Math.min(position.left, innerWidth - rect.width - 8),
      );
      const top = Math.max(
        8,
        Math.min(position.top, innerHeight - rect.height - 8),
      );
      if (left !== position.left || top !== position.top)
        setPosition({ left, top });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(menu.current);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [open, position, translation]);
  useEffect(() => {
    if (!open) return;
    const outside = (e) => {
      if (!e.target.closest(".claude-copy")) close();
    };
    const escape = (e) => {
      if (e.key === "Escape" && !e.target.closest(".claude-menu-submenu")) {
        e.preventDefault();
        e.stopPropagation();
        close();
        terminal.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div className="claude-copy">
      <Button
        size="small"
        aria-expanded={open}
        onPointerDown={() => {
          if (!open) setSelection(selectedText(container, terminal));
        }}
        onClick={(e) => {
          if (open) close();
          else {
            if (selection === null)
              setSelection(selectedText(container, terminal));
            const box = e.currentTarget.getBoundingClientRect();
            setPosition({
              left: Math.max(8, box.right - 280),
              top: box.bottom + 8,
            });
            setOpen(true);
          }
        }}
      >
        复制
      </Button>
      {open && translation && (
        <div
          ref={menu}
          className="claude-copy-menu claude-translation"
          style={position}
          role="dialog"
          aria-label="AI 翻译结果"
        >
          <TerminalTranslation api={api} text={translation} close={close} />
        </div>
      )}
      {open && !translation && (
        <div
          ref={menu}
          className={"claude-copy-menu" + (position ? " is-context-menu" : "")}
          style={position || undefined}
          role="group"
          aria-label="复制终端内容"
        >
          <div className="claude-menu-header">
            <span>
              <MenuIcon kind="terminal" />
              终端工具
            </span>
            <button
              className="claude-menu-close"
              aria-label="关闭复制菜单"
              onClick={close}
            >
              <MenuIcon kind="close" />
            </button>
          </div>
          <div className="claude-menu-primary">
            <MenuItem
              icon="copy"
              hint="⌘ / Ctrl C"
              onClick={() => copy("selection")}
            >
              复制选中文字
            </MenuItem>
            <MenuItem
              icon="paste"
              hint="⌘ / Ctrl V"
              disabled={!connected}
              onClick={paste}
            >
              粘贴
            </MenuItem>
            {api && (
              <MenuItem
                icon="translate"
                disabled={!selection?.trim()}
                title={
                  selection?.trim()
                    ? "仅将选中文字发送给栖站 AI 翻译"
                    : "请先选中文字"
                }
                onClick={() => {
                  generation.current++;
                  setTranslation(selection);
                }}
              >
                AI 翻译
              </MenuItem>
            )}
          </div>
          <MenuGroups
            groups={[
              {
                key: "selection",
                label: "选择与复制",
                icon: "select",
                content: (
                  <>
                    <MenuItem
                      onClick={() => {
                        terminal.current?.selectAll();
                        setSelection(terminal.current?.getSelection() || "");
                        setMessage("已选中全部终端记录");
                      }}
                    >
                      全选终端记录
                    </MenuItem>
                    <MenuItem
                      onClick={() =>
                        act(() => terminal.current?.clearSelection())
                      }
                    >
                      取消文字选择
                    </MenuItem>
                    <div className="claude-menu-divider" />
                    <MenuItem onClick={() => copy("screen")}>
                      复制当前屏幕
                    </MenuItem>
                    <MenuItem onClick={() => copy("all")}>
                      复制全部记录
                    </MenuItem>
                  </>
                ),
              },
              {
                key: "history",
                label: "历史与记录",
                icon: "history",
                content: (
                  <>
                    <MenuItem
                      onClick={() => {
                        setSearch("");
                        searchPosition.current = -1;
                      }}
                    >
                      搜索终端历史
                    </MenuItem>
                    <MenuItem onClick={exportText}>导出记录 TXT</MenuItem>
                    <div className="claude-menu-divider" />
                    <MenuItem onClick={() => goToEdge(false)}>
                      跳到记录顶部
                    </MenuItem>
                    <MenuItem onClick={() => goToEdge(true)}>
                      回到最新输出
                    </MenuItem>
                    <small className="claude-menu-note">
                      范围：当前浏览器保留的记录
                    </small>
                  </>
                ),
              },
              {
                key: "terminal",
                label: "终端与显示",
                icon: "terminal",
                content: (
                  <>
                    <MenuItem onClick={() => act(toggleFullscreen)}>
                      {fullscreen ? "退出全屏" : "切换网页全屏"}
                    </MenuItem>
                    <div className="claude-menu-divider" />
                    <MenuItem
                      danger
                      disabled={!connected}
                      title="向当前进程发送 Ctrl+C，可能停止正在执行的任务"
                      onClick={() => act(interrupt)}
                    >
                      中断当前命令（Ctrl+C）
                    </MenuItem>
                  </>
                ),
              },
            ]}
          />
          {pasteInput !== null && (
            <div className="claude-menu-form">
              <label htmlFor="claude-manual-paste">剪贴板内容</label>
              <textarea
                id="claude-manual-paste"
                aria-label="手动粘贴终端文字"
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                autoFocus
              />
              <MenuItem
                disabled={!connected || !pasteInput}
                onClick={() => insert(pasteInput)}
              >
                粘贴到终端
              </MenuItem>
            </div>
          )}
          {search !== null && (
            <div className="claude-copy-search">
              <input
                aria-label="搜索终端历史文字"
                value={search}
                placeholder="搜索已加载的终端内容"
                onChange={(e) => {
                  setSearch(e.target.value);
                  searchPosition.current = -1;
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    find(e.shiftKey);
                  }
                }}
                autoFocus
              />
              <MenuItem disabled={!search} onClick={() => find(true)}>
                上一个匹配
              </MenuItem>
              <MenuItem disabled={!search} onClick={() => find(false)}>
                下一个匹配
              </MenuItem>
            </div>
          )}

          {message && <span role="status">{message}</span>}
          {manual && (
            <textarea
              aria-label="手动复制终端文字"
              readOnly
              value={manual}
              onFocus={(e) => e.target.select()}
            />
          )}
        </div>
      )}
    </div>
  );
}
