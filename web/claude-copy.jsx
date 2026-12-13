import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "animal-island-ui";
import {
  terminalText,
  writeClipboard,
  findTerminalText,
} from "./claude-copy.mjs";

export function TerminalCopy({
  terminal,
  shortcut,
  container,
  connected,
  toggleFullscreen,
  fullscreen,
  interrupt,
}) {
  const [open, setOpen] = useState(false),
    [message, setMessage] = useState(""),
    [manual, setManual] = useState(""),
    [position, setPosition] = useState(null),
    [pasteInput, setPasteInput] = useState(null),
    [search, setSearch] = useState(null);
  const menu = useRef(),
    selection = useRef(null),
    searchPosition = useRef(-1);
  const generation = useRef(0);
  function close() {
    generation.current++;
    setOpen(false);
    setPosition(null);
    setPasteInput(null);
    setSearch(null);
    selection.current = null;
    setManual("");
    setMessage("");
  }
  async function copy(scope) {
    const text =
      scope === "selection" && selection.current !== null
        ? selection.current
        : terminalText(terminal.current, scope);
    const current = ++generation.current;
    setOpen(true);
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
  }, [terminal, shortcut]);
  function find(backwards = false) {
    const found = findTerminalText(
      terminal.current,
      search,
      searchPosition.current,
      backwards,
    );
    if (found) {
      searchPosition.current = found.start;
      selection.current = terminal.current.getSelection();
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
    const context = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      generation.current++;
      selection.current = terminal.current?.getSelection() || "";
      setManual("");
      setPasteInput(null);
      setSearch(null);
      setMessage("");
      setPosition({ left: event.clientX, top: event.clientY });
      setOpen(true);
    };
    target.addEventListener("contextmenu", context, true);
    return () => target.removeEventListener("contextmenu", context, true);
  }, [container, terminal]);
  useLayoutEffect(() => {
    if (!open || !position || !menu.current) return;
    const rect = menu.current.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(position.left, window.innerWidth - rect.width - 8),
    );
    const top = Math.max(
      8,
      Math.min(position.top, window.innerHeight - rect.height - 8),
    );
    if (left !== position.left || top !== position.top)
      setPosition({ left, top });
  }, [open, position, message, manual, pasteInput, search]);
  useEffect(() => {
    if (!open) return;
    const outside = (e) => {
      if (!e.target.closest(".claude-copy")) close();
    };
    const escape = (e) => {
      if (e.key === "Escape") {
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
        onClick={() => (open ? close() : setOpen(true))}
      >
        复制
      </Button>
      {open && (
        <div
          ref={menu}
          className={"claude-copy-menu" + (position ? " is-context-menu" : "")}
          style={position || undefined}
          role="group"
          aria-label="复制终端内容"
        >
          <Button size="small" onClick={() => copy("selection")}>
            复制选中文字
          </Button>
          <Button size="small" onClick={() => copy("screen")}>
            复制当前屏幕
          </Button>
          <Button size="small" onClick={() => copy("all")}>
            复制全部记录
          </Button>
          <Button size="small" disabled={!connected} onClick={paste}>
            粘贴
          </Button>
          <Button
            size="small"
            onClick={() => {
              terminal.current?.selectAll();
              selection.current = terminal.current?.getSelection() || "";
              setMessage("已选中全部终端记录");
            }}
          >
            全选终端记录
          </Button>
          {pasteInput !== null && (
            <>
              <textarea
                aria-label="手动粘贴终端文字"
                value={pasteInput}
                onChange={(e) => setPasteInput(e.target.value)}
                autoFocus
              />
              <Button
                size="small"
                disabled={!connected || !pasteInput}
                onClick={() => insert(pasteInput)}
              >
                粘贴到终端
              </Button>
            </>
          )}

          <div className="claude-copy-section">
            <Button
              size="small"
              onClick={() => {
                setSearch("");
                searchPosition.current = -1;
              }}
            >
              搜索终端历史
            </Button>
            <Button size="small" onClick={exportText}>
              导出记录 TXT
            </Button>
            <Button
              size="small"
              onClick={() => act(() => terminal.current?.scrollToTop())}
            >
              跳到记录顶部
            </Button>
            <Button
              size="small"
              onClick={() => act(() => terminal.current?.scrollToBottom())}
            >
              回到最新输出
            </Button>
            <Button
              size="small"
              onClick={() => act(() => terminal.current?.clearSelection())}
            >
              取消文字选择
            </Button>
            <Button size="small" onClick={() => act(toggleFullscreen)}>
              {fullscreen ? "退出全屏" : "切换网页全屏"}
            </Button>
            <Button
              size="small"
              disabled={!connected}
              title="向当前进程发送 Ctrl+C，可能停止正在执行的任务"
              onClick={() => act(interrupt)}
            >
              中断当前命令（Ctrl+C）
            </Button>
          </div>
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
              <Button
                size="small"
                disabled={!search}
                onClick={() => find(true)}
              >
                上一个匹配
              </Button>
              <Button
                size="small"
                disabled={!search}
                onClick={() => find(false)}
              >
                下一个匹配
              </Button>
            </div>
          )}
          <small>粘贴使用终端的粘贴模式，不额外发送回车。</small>
          <small>全部记录包含当前浏览器已保留的终端历史。</small>
          {message && <span role="status">{message}</span>}
          {manual && (
            <textarea
              aria-label="手动复制终端文字"
              readOnly
              value={manual}
              onFocus={(e) => e.target.select()}
            />
          )}
          <Button size="small" onClick={close}>
            关闭复制菜单
          </Button>
        </div>
      )}
    </div>
  );
}
