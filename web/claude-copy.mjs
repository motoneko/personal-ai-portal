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

// Map UTF-16 matches back to terminal cells (wide CJK and soft wraps included).
export function findTerminalText(
  term,
  query,
  previous = -1,
  backwards = false,
) {
  if (!term || !query) return null;
  const buffer = term.buffer.active,
    matches = [];
  let text = "",
    cells = [];
  function collect() {
    let at = 0;
    while (
      (at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase(), at)) !==
      -1
    ) {
      const start = cells[at],
        end = cells[at + query.length - 1];
      if (start && end)
        matches.push({
          start: start.pos,
          length: end.pos + end.width - start.pos,
        });
      at += Math.max(1, query.length);
    }
    text = "";
    cells = [];
  }
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y);
    if (!line) continue;
    if (!line.isWrapped) collect();
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x);
      if (!cell || !cell.getWidth()) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let i = 0; i < chars.length; i++)
        cells.push({ pos: y * term.cols + x, width: cell.getWidth() });
    }
  }
  collect();
  if (!matches.length) return null;
  const index = backwards
    ? (matches.findLastIndex((m) => m.start < previous) + matches.length) %
      matches.length
    : Math.max(
        0,
        matches.findIndex((m) => m.start > previous),
      );
  const found = matches[index],
    row = Math.floor(found.start / term.cols);
  term.select(found.start % term.cols, row, found.length);
  term.scrollToLine(row);
  return { ...found, index: index + 1, total: matches.length };
}
