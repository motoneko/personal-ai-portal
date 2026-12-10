// Read xterm's rendered buffer: no ANSI control sequences or hidden HTML.
export function terminalText(term, scope) {
  if (!term) return "";
  if (scope === "selection") return term.getSelection();
  const buffer = term.buffer.active;
  const start = scope === "screen" ? buffer.viewportY : 0;
  const end =
    scope === "screen"
      ? Math.min(buffer.length, start + term.rows)
      : buffer.length;
  let text = "";
  for (let i = start; i < end; i++) {
    const line = buffer.getLine(i);
    if (!line) continue;
    if (i > start && !line.isWrapped) text += "\n";
    // Soft-wrapped lines belong to one original line. Preserve their spaces.
    text += line.translateToString(!buffer.getLine(i + 1)?.isWrapped);
  }
  return text.replace(/\n+$/, "");
}

export async function writeClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {}
  // Browser policy may deny clipboard access; keep a manual-copy fallback.
  const input = document.createElement("textarea");
  input.value = text;
  input.readOnly = true;
  input.style.cssText =
    "position:fixed;left:0;top:0;opacity:0;pointer-events:none";
  const focus = document.activeElement;
  // Native fullscreen only allows focus within its top-layer element.
  (document.fullscreenElement || document.body).appendChild(input);
  input.select();
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } catch {}
  input.remove();
  if (focus?.isConnected) focus.focus({ preventScroll: true });
  return copied;
}
