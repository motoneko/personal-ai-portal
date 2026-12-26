import React from "react";
import { Button } from "animal-island-ui";

export const appearanceKey = "qizhan.claude.terminal-style.v1";
export const defaults = {
  theme: "system",
  font: "system",
  fontSize: 15,
  lineHeight: 1,
  cursor: "block",
  blink: true,
};
export const fonts = {
  system: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
  classic: "Consolas, Monaco, 'Liberation Mono', monospace",
  courier: "'Courier New', Courier, monospace",
};
export const themes = [
  ["system", "跟随栖站"],
  ["paper", "浅色纸张"],
  ["forest", "深色森林"],
  ["midnight", "经典黑"],
  ["warm", "柔和暖色"],
];
export function normalizeAppearance(value) {
  const v = value && typeof value === "object" ? value : {};
  const number = (key, min, max) =>
    typeof v[key] === "number" && Number.isFinite(v[key])
      ? Math.min(max, Math.max(min, v[key]))
      : defaults[key];
  return {
    theme: themes.some(([id]) => id === v.theme) ? v.theme : defaults.theme,
    font: Object.keys(fonts).includes(v.font) ? v.font : defaults.font,
    fontSize: Math.round(number("fontSize", 10, 32)),
    lineHeight: Math.round(number("lineHeight", 1, 1.8) * 100) / 100,
    cursor: ["bar", "block", "underline"].includes(v.cursor)
      ? v.cursor
      : defaults.cursor,
    blink: typeof v.blink === "boolean" ? v.blink : defaults.blink,
  };
}
export function readAppearance() {
  try {
    return normalizeAppearance(JSON.parse(localStorage.getItem(appearanceKey)));
  } catch {
    return { ...defaults };
  }
}
export function terminalTheme(selected) {
  const id =
    selected === "system"
      ? document.documentElement.dataset.portalTheme === "dark"
        ? "forest"
        : "paper"
      : selected;
  const colors = {
    paper: ["#fcf9ee", "#574635", "#527854", "#ffd176"],
    forest: ["#232821", "#eee8d9", "#9ed8bd", "#83581e"],
    midnight: ["#111827", "#e5e7eb", "#93c5fd", "#80521f"],
    warm: ["#f4ead5", "#513c2c", "#8b5e34", "#f5bd6c"],
  };
  const [background, foreground, cursor, selectionBackground] =
    colors[id] || colors.paper;
  return {
    background,
    foreground,
    cursor,
    selectionBackground,
    selectionForeground: foreground,
    cursorAccent: background,
    scrollbarSliderBackground: foreground + "66",
    scrollbarSliderHoverBackground: cursor + "b3",
    scrollbarSliderActiveBackground: cursor,
  };
}

export function AppearanceSettings({ value, onChange }) {
  const update = (key, v) =>
    onChange(normalizeAppearance({ ...value, [key]: v }));
  return (
    <div className="claude-appearance" role="region" aria-label="终端显示设置">
      <div className="claude-appearance-heading">
        <span>按你的习惯阅读和输入</span>
        <Button size="small" onClick={() => onChange({ ...defaults })}>
          恢复默认
        </Button>
      </div>
      <div className="claude-appearance-grid">
        <label>
          终端配色
          <select
            value={value.theme}
            onChange={(e) => update("theme", e.target.value)}
          >
            {themes.map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          终端字体
          <select
            value={value.font}
            onChange={(e) => update("font", e.target.value)}
          >
            <option value="system">系统等宽</option>
            <option value="classic">Consolas / Monaco</option>
            <option value="courier">Courier New</option>
          </select>
        </label>
        <label>
          字号 <output>{value.fontSize}px</output>
          <input
            aria-label="终端字号"
            type="range"
            min="10"
            max="32"
            step="1"
            value={value.fontSize}
            onChange={(e) => update("fontSize", Number(e.target.value))}
          />
        </label>
        <label>
          行距 <output>{value.lineHeight.toFixed(2)}</output>
          <input
            aria-label="终端行距"
            type="range"
            min="1"
            max="1.8"
            step="0.05"
            value={value.lineHeight}
            onChange={(e) => update("lineHeight", Number(e.target.value))}
          />
        </label>
        <label>
          光标形状
          <select
            value={value.cursor}
            onChange={(e) => update("cursor", e.target.value)}
          >
            <option value="bar">竖线</option>
            <option value="block">方块</option>
            <option value="underline">下划线</option>
          </select>
        </label>
        <label className="claude-appearance-check">
          <input
            type="checkbox"
            checked={value.blink}
            onChange={(e) => update("blink", e.target.checked)}
          />
          光标闪烁
        </label>
      </div>
      <small>即时生效，保存在当前浏览器；字体不可用时自动使用等宽字体。</small>
    </div>
  );
}
