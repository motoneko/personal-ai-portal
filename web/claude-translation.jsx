import React, { useEffect, useState } from "react";
import { Button } from "animal-island-ui";
import { languages, translateText } from "./translator.jsx";
import { writeClipboard } from "./claude-copy.mjs";
import { MenuIcon } from "./claude-menu.jsx";

export function TerminalTranslation({ api, text, close }) {
  const [target, setTarget] = useState("auto"),
    [attempt, setAttempt] = useState(0),
    [result, setResult] = useState(null),
    [copy, setCopy] = useState("");
  const tooLong = new TextEncoder().encode(text).length > 100000;

  useEffect(() => {
    if (tooLong) return;
    const request = new AbortController();
    setResult(null);
    setCopy("");
    translateText(api, text, target, request.signal)
      .then((data) => {
        if (request.signal.aborted) return;
        if (!data.text?.trim()) throw new Error("没有收到译文，请重试。");
        setResult({ text: data.text });
      })
      .catch((error) => {
        if (!request.signal.aborted) setResult({ error: error.message });
      });
    return () => request.abort();
  }, [api, text, target, attempt, tooLong]);

  return (
    <>
      <div className="claude-menu-header">
        <span>
          <MenuIcon kind="translate" />
          AI 翻译
        </span>
        <button
          type="button"
          autoFocus
          className="claude-menu-close"
          aria-label="关闭翻译"
          onClick={close}
        >
          <MenuIcon kind="close" />
        </button>
      </div>
      {tooLong ? (
        <p role="alert">选区超过翻译上限，请缩小范围后重试。</p>
      ) : (
        <>
          <label>
            译为
            <select
              aria-label="翻译目标语言"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            >
              {languages.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <details>
            <summary>选中原文</summary>
            <div dir="auto">{text}</div>
          </details>
          {!result && <span role="status">正在翻译…</span>}
          {result?.error && <p role="alert">{result.error}</p>}
          {result?.text && (
            <div
              className="claude-translation-result"
              dir="auto"
              aria-live="polite"
              tabIndex={0}
            >
              {result.text}
            </div>
          )}
          {result && (
            <div className="claude-translation-actions">
              <Button size="small" onClick={() => setAttempt((n) => n + 1)}>
                重新翻译
              </Button>
              {result.text && (
                <Button
                  size="small"
                  type="primary"
                  onClick={async () => {
                    setCopy(
                      (await writeClipboard(result.text))
                        ? "已复制"
                        : "请选中译文手动复制",
                    );
                  }}
                >
                  {copy === "已复制" ? copy : "复制译文"}
                </Button>
              )}
            </div>
          )}
          {copy && copy !== "已复制" && <span role="status">{copy}</span>}
        </>
      )}
    </>
  );
}
