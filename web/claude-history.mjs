// Only compare rendered, printable xterm cells. Do not store escape sequences,
// raw frames, credentials or terminal history outside this mounted session.
const compact = (text) => text.replace(/[\s\x60*_#❯●│─]+/gu, "");

function readRows(buffer) {
  return Array.from({ length: Math.min(buffer.length, 180) }, (_, i) => {
    const wrapped = buffer.getLine(i + 1)?.isWrapped;
    const text = buffer.getLine(i)?.translateToString(!wrapped) || "";
    return wrapped ? text : text + "\n";
  });
}

// Full-screen programs repaint the alternate buffer, which has no scrollback.
// Accept an upward shift only when an unchanged block follows the displaced
// rows. Ignore paint-only changes, shrinking windows and unrelated redraws.
function scrolledRows(before, after) {
  if (!before || before.length !== after.length) return [];
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  if (start > 4 || start >= before.length - 1) return [];
  for (let i = start + 1; i < before.length; i++) {
    if (before[i] !== after[start]) continue;
    let first = "";
    for (let j = i; j < before.length; j++) {
      if (before[j] !== after[start + j - i]) break;
      const text = compact(before[j]);
      if (!text) continue;
      if (first && text !== first) return before.slice(start, i);
      first = text;
    }
  }
  return [];
}

// Only hide complete turns still visible in the live buffer. Keep the original
// messages so the next repaint can reveal them without waiting for a fetch.
function overlapStart(messages, rows) {
  const live = compact(rows.join(""));
  let end = live.length,
    first = messages.length;
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = messages[i];
    if (!text || text.length > end) break;
    const index = live.lastIndexOf(text, end - text.length);
    if (index < 0) break;
    if (text.length >= 16 && index < 400) first = i;
    end = index;
  }
  return first;
}

// Match the tail of the saved transcript against temporary rendered rows.
// Adjacent short rows can match together, but a single common token cannot
// remove unrelated lines.
function unsavedRows(lines, saved) {
  if (!saved || !lines.length) return lines;
  const keep = [];
  for (let i = 0; i < lines.length; i++) {
    let text = compact(lines[i]),
      end = i;
    while (text.length < 12 && end + 1 < lines.length && end - i < 5)
      text += compact(lines[++end]);
    if (text.length >= 12 && saved.includes(text)) i = end;
    else keep.push(lines[i]);
  }
  return keep;
}

export function createHistory() {
  let messages = [],
    normalized = [],
    truncated = false,
    saved = "",
    previous,
    cols,
    pending = [],
    visible = 0,
    displayed = [],
    previousBuffer;
  return function update(term, result, reset = false) {
    const buffer = term.buffer.active;
    const alternate = buffer.type === "alternate";
    if (reset || cols !== term.cols || previousBuffer !== buffer.type)
      previous = undefined;
    const changed =
      result?.messages?.length &&
      (truncated !== !!result.truncated ||
        result.messages.length !== messages.length ||
        result.messages.some(
          (m, i) => m.text !== messages[i].text || m.role !== messages[i].role,
        ));
    if (changed) {
      messages = result.messages;
      truncated = !!result.truncated;
      normalized = messages.map((m) => compact(m.text));
      saved = normalized.slice(-12).join("");
    }
    const checkOverlap =
      changed ||
      reset ||
      previousBuffer !== buffer.type ||
      visible < messages.length;
    previousBuffer = buffer.type;
    cols = term.cols;
    if (!alternate && !checkOverlap) return;
    const rows = readRows(buffer);
    const lost = alternate ? scrolledRows(previous, rows) : [];
    previous = alternate ? rows : undefined;
    if (changed) pending = unsavedRows(pending, saved);
    const added = unsavedRows(lost, saved);
    if (added.length) pending = pending.concat(added).slice(-1500);
    const count = checkOverlap ? overlapStart(normalized, rows) : visible;
    if (!changed && count === visible && !added.length) return;
    if (changed || count !== visible) displayed = messages.slice(0, count);
    visible = count;
    return {
      messages: displayed,
      truncated,
      pending: pending.join("").replace(/\n$/, ""),
    };
  };
}
