import React, { useState } from "react";
import { Button, Card, Select } from "animal-island-ui";
export const languages = [
  ["auto", "自动（中文 → 英文，其他 → 中文）"],
  ["zh", "简体中文"],
  ["zh-TW", "繁体中文"],
  ["en", "英语"],
  ["ja", "日语"],
  ["ko", "韩语"],
  ["fr", "法语"],
  ["de", "德语"],
  ["es", "西班牙语"],
  ["pt", "葡萄牙语"],
  ["ru", "俄语"],
  ["ar", "阿拉伯语"],
  ["it", "意大利语"],
  ["vi", "越南语"],
  ["th", "泰语"],
  ["id", "印度尼西亚语"],
];
export function translateText(api, prompt, targetLanguage, signal) {
  return api("generate", {
    method: "POST",
    signal,
    body: { mode: "translate", prompt, targetLanguage },
  });
}

export default function Translator({ api }) {
  const [text, setText] = useState(""),
    [target, setTarget] = useState("auto"),
    [result, setResult] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [copied, setCopied] = useState(false);
  async function translate(e) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    setResult("");
    setCopied(false);
    try {
      const data = await translateText(api, text, target);
      setResult(data.text);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="translator">
      <Card>
        <form onSubmit={translate}>
          <label htmlFor="translation-source">原文 · 自动识别语言</label>
          <textarea
            id="translation-source"
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={busy}
            required
            placeholder="输入或粘贴需要翻译的文本…"
          />
          <label id="translation-target-label">目标语言</label>
          <Select
            aria-label="目标语言"
            value={target}
            onChange={setTarget}
            disabled={busy}
            options={languages.map(([key, label]) => ({ key, label }))}
          />
          <p className="muted">
            默认中文译为英文，其他语言译为中文；选择目标语言后优先使用你的选择。
          </p>
          <Button
            htmlType="submit"
            type="primary"
            loading={busy}
            disabled={busy || !text.trim()}
          >
            翻译
          </Button>
          {busy && <p role="status">正在识别语言并翻译…</p>}
          {error && <p role="alert">{error}</p>}
        </form>
      </Card>
      <Card>
        <div className="row spread">
          <h2>译文</h2>
          <Button
            disabled={!result || busy}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(result);
                setCopied(true);
              } catch {
                setError("复制失败，请手动选择译文复制");
              }
            }}
          >
            {copied ? "已复制" : "复制译文"}
          </Button>
        </div>
        {result ? (
          <pre className="translation-result" dir="auto">
            {result}
          </pre>
        ) : (
          <p className="muted">译文会显示在这里。</p>
        )}
      </Card>
    </div>
  );
}
