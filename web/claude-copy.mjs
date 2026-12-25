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

// Claude enables mouse reporting in full-screen mode. In that mode xterm
// sends drags to the PTY and disables its selection service. Wait until the
// gesture is clear, then let xterm handle a click normally or a drag with
// its local selection modifier. Keep xterm's own wide-cell and wrap logic.
export function bindTerminalMouse(container, terminal) {
  const mac = navigator.platform.startsWith("Mac");
  let pending = null;
  function cancel() {
    pending = null;
    document.removeEventListener("mousemove", drag, true);
    document.removeEventListener("mouseup", release, true);
  }
  function begin(local) {
    const { screen, down } = pending;
    cancel();
    if (!container.contains(screen)) return;
    screen.dispatchEvent(
      new MouseEvent("mousedown", {
        bubbles: true,
        cancelable: true,
        view: window,
        detail: down.detail,
        clientX: down.clientX,
        clientY: down.clientY,
        buttons: 1,
        shiftKey: local && !mac,
        altKey: local && mac,
      }),
    );
  }
  function drag(event) {
    if (!(event.buttons & 1)) return cancel();
    if (
      Math.hypot(
        event.clientX - pending.down.clientX,
        event.clientY - pending.down.clientY,
      ) >= 3
    )
      begin(true);
  }
  function release(event) {
    // Capture runs before xterm's document mouseup listener.
    if (event.button === 0) begin(false);
  }
  function down(event) {
    if (!event.isTrusted) return;
    cancel();
    if (event.button === 2 || (mac && event.ctrlKey && event.button === 0)) {
      // Keep the context menu local, including when xterm reports all buttons.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const term = terminal.current;
    const screen = event.target.closest(".xterm-screen");
    if (
      !term ||
      term.modes.mouseTrackingMode === "none" ||
      event.button !== 0 ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !screen
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    term.clearSelection();
    // Rows and spans can be replaced by output while the button is down.
    pending = { screen, down: event };
    if (event.detail > 1) return begin(true);
    document.addEventListener("mousemove", drag, true);
    document.addEventListener("mouseup", release, true);
  }
  function hover(event) {
    // In all-motion mode even a hover report clears xterm's selection.
    if (
      !event.buttons &&
      event.target.closest(".xterm") &&
      terminal.current?.hasSelection() &&
      terminal.current.modes.mouseTrackingMode === "any"
    )
      event.stopPropagation();
  }
  const listeners = new AbortController();
  const options = { capture: true, signal: listeners.signal };
  container.addEventListener("mousedown", down, options);
  container.addEventListener("mousemove", hover, options);
  container.addEventListener("pointercancel", cancel, options);
  window.addEventListener("blur", cancel, { signal: listeners.signal });
  return () => {
    cancel();
    listeners.abort();
  };
}
