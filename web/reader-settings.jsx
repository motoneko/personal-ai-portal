import React, { useEffect, useState } from "react";
import { Button, Input, Select, Switch } from "animal-island-ui";

export const READER_DEFAULTS = Object.freeze({
  fontSize: 18,
  lineHeight: 1.9,
  width: 1040,
  unlimitedWidth: false,
  padding: 24,
  paragraphGap: 20,
  letterSpacing: 0,
  codeSize: 15,
  codeLineHeight: 1.7,
  font: "island",
  theme: "island",
  wrapCode: false,
});
const numeric = [
  ["fontSize", "正文字号", 14, 32, 1, "px"],
  ["lineHeight", "正文行距", 1.3, 2.6, 0.1, "倍"],
  ["width", "正文最大宽度", 560, Infinity, 20, "px"],
  ["padding", "正文留白", 12, 64, 2, "px"],
  ["paragraphGap", "段落间距", 0, 48, 2, "px"],
  ["letterSpacing", "字间距", 0, 3, 0.1, "px"],
  ["codeSize", "代码字号", 12, 26, 1, "px"],
  ["codeLineHeight", "代码行距", 1.3, 2.4, 0.1, "倍"],
];
const choices = {
  font: [
    { key: "island", label: "岛屿字体" },
    { key: "system", label: "系统无衬线" },
    { key: "serif", label: "衬线阅读字体" },
  ],
  theme: [
    { key: "island", label: "岛屿暖色" },
    { key: "paper", label: "明亮纸张" },
    { key: "night", label: "深色阅读" },
  ],
};
const storageKey = "portal.reader.display.v1";
export function normalizeReaderSettings(input) {
  const result = { ...READER_DEFAULTS };
  if (!input || typeof input !== "object") return result;
  for (const [key, , min, max] of numeric) {
    if (typeof input[key] === "number" && Number.isFinite(input[key]))
      result[key] = Math.min(max, Math.max(min, input[key]));
  }
  for (const key of Object.keys(choices))
    if (choices[key].some((option) => option.key === input[key]))
      result[key] = input[key];
  if (typeof input.unlimitedWidth === "boolean")
    result.unlimitedWidth = input.unlimitedWidth;
  if (typeof input.wrapCode === "boolean") result.wrapCode = input.wrapCode;
  return result;
}
export function useReaderSettings() {
  const [settings, setSettings] = useState(() => {
    try {
      return normalizeReaderSettings(
        JSON.parse(localStorage.getItem(storageKey)),
      );
    } catch {
      return { ...READER_DEFAULTS };
    }
  });
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }, [settings]);
  return [settings, setSettings, saved];
}
export function readerStyle(settings) {
  return {
    "--reader-size": `${settings.fontSize}px`,
    "--reader-leading": settings.lineHeight,
    "--reader-width": settings.unlimitedWidth ? "none" : `${settings.width}px`,
    "--reader-padding": `${settings.padding}px`,
    "--reader-paragraph": `${settings.paragraphGap}px`,
    "--reader-tracking": `${settings.letterSpacing}px`,
    "--reader-code-size": `${settings.codeSize}px`,
    "--reader-code-leading": settings.codeLineHeight,
    "--reader-font": {
      island: "var(--animal-font-family)",
      system: "system-ui, sans-serif",
      serif: 'Georgia, "Noto Serif SC", "Songti SC", SimSun, serif',
    }[settings.font],
  };
}
function NumberSetting({ spec, value, onChange, disabled }) {
  const [key, label, min, max, step, unit] = spec;
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <div className="reader-setting">
      <label htmlFor={`reader-${key}`}>
        {label} <span>{unit}</span>
      </label>
      <Input
        id={`reader-${key}`}
        type="number"
        min={min}
        max={Number.isFinite(max) ? max : undefined}
        disabled={disabled}
        step={step}
        value={draft}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          const n = Number(next);
          if (next !== "" && Number.isFinite(n) && n >= min && n <= max)
            onChange(n);
        }}
        onBlur={() => {
          const n = Number(draft);
          const next =
            draft !== "" && Number.isFinite(n)
              ? Math.min(max, Math.max(min, n))
              : value;
          setDraft(String(next));
          onChange(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </div>
  );
}
export default function ReaderSettings({ settings, setSettings, saved }) {
  const update = (key, value) =>
    setSettings((previous) => ({ ...previous, [key]: value }));
  return (
    <section
      id="reader-settings"
      className="reader-settings"
      aria-label="阅读显示设置"
    >
      <div className="reader-settings-heading">
        <div>
          <h3>阅读显示设置</h3>
          <p role="status">
            {saved
              ? "即时预览 · 已保存在此浏览器"
              : "即时预览 · 浏览器禁止保存，仅本次生效"}
          </p>
        </div>
        <Button
          size="small"
          onClick={() => setSettings({ ...READER_DEFAULTS })}
        >
          恢复默认
        </Button>
      </div>
      <div className="reader-settings-grid">
        {Object.entries(choices).map(([key, options]) => (
          <div key={key} className="reader-setting">
            <label id={`reader-${key}-label`}>
              {key === "font" ? "正文字体" : "阅读主题"}
            </label>
            <Select
              aria-labelledby={`reader-${key}-label`}
              options={options}
              value={settings[key]}
              onChange={(value) => update(key, value)}
            />
          </div>
        ))}
        {numeric.map((spec) => (
          <NumberSetting
            key={spec[0]}
            spec={spec}
            value={settings[spec[0]]}
            disabled={spec[0] === "width" && settings.unlimitedWidth}
            onChange={(value) => update(spec[0], value)}
          />
        ))}
      </div>
      <div className="reader-setting-toggle">
        <span id="reader-unlimited-label">不限制正文宽度</span>
        <Switch
          aria-labelledby="reader-unlimited-label"
          checked={settings.unlimitedWidth}
          onChange={(value) => update("unlimitedWidth", value)}
        />
      </div>
      <div className="reader-setting-toggle">
        <span id="reader-wrap-label">代码长行自动换行</span>
        <Switch
          aria-labelledby="reader-wrap-label"
          checked={settings.wrapCode}
          onChange={(value) => update("wrapCode", value)}
        />
      </div>
      <p className="reader-settings-help">
        宽度可自由输入，无最大数值限制；开启“不限制正文宽度”时铺满可用阅读区域。进入阅读模式可使用更宽的空间，小屏自动适配。只调整显示，不修改笔记内容。
      </p>
    </section>
  );
}
