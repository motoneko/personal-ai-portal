import React, { useEffect, useRef, useState } from "react";
import { Button } from "animal-island-ui";
import { terminalText, writeClipboard } from "./claude-copy.mjs";

export function TerminalCopy({ terminal, shortcut }) {
  const [open, setOpen] = useState(false),
    [message, setMessage] = useState(""),
    [manual, setManual] = useState("");
  const generation = useRef(0);
  function close() {
    generation.current++;
    setOpen(false);
    setManual("");
    setMessage("");
  }
  async function copy(scope) {
    const text = terminalText(terminal.current, scope);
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
          className="claude-copy-menu"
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
