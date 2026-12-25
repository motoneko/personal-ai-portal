import { test } from "node:test";
import assert from "node:assert/strict";
import { findTerminalText, terminalText } from "../web/claude-copy.mjs";
import { createHistory } from "../web/claude-history.mjs";
function term(lines, cols = 8) {
  const rows = lines.map(([text, isWrapped]) => {
    const cells = [];
    for (const char of text) {
      const width = /[你好吗]/.test(char) ? 2 : 1;
      cells.push({ getChars: () => char, getWidth: () => width });
      if (width === 2) cells.push({ getChars: () => "", getWidth: () => 0 });
    }
    while (cells.length < cols)
      cells.push({ getChars: () => "", getWidth: () => 1 });
    return {
      isWrapped,
      length: cols,
      getCell: (i) => cells[i],
      translateToString: (trim) =>
        trim
          ? text
          : text +
            " ".repeat(
              cols -
                cells
                  .filter((c) => c.getWidth())
                  .reduce((n, c) => n + (c.getChars() ? c.getWidth() : 0), 0),
            ),
    };
  });
  return {
    cols,
    rows: lines.length,
    buffer: {
      active: { length: rows.length, viewportY: 0, getLine: (i) => rows[i] },
    },
    select(...args) {
      this.selected = args;
    },
    scrollToLine(row) {
      this.row = row;
    },
  };
}
function screen(lines, cols = 40) {
  const t = term(
    lines.map((line) => (typeof line === "string" ? [line, false] : line)),
    cols,
  );
  t.buffer.active.type = "alternate";
  return t;
}
test("a saved turn reappears when the alternate screen no longer shows it", () => {
  const history = createHistory();
  const text = "Earlier answer on screen";
  const saved = { messages: [{ role: "assistant", text }] };
  assert.deepEqual(
    history(screen([text, "line 2", "line 3"]), saved).messages,
    [],
  );
  const restored = history(screen(["line 2", "line 3", "streaming"]));
  assert.deepEqual(restored.messages, saved.messages);
  assert.equal(restored.pending, "");
  assert.equal(
    history(screen(["line 2", "line 3", "streaming 2"]), saved),
    undefined,
  );
});
test("a first unsaved reply keeps soft wraps and stays local until saved", () => {
  const history = createHistory();
  const start = "abc你好x";
  const text = start + "yz12345";
  history(screen([[start, false], ["yz12345", true], "hold 1", "hold 2"], 8));
  const t = screen(["hold 1", "hold 2", "hold 3", "hold 4"], 8);
  assert.equal(history(t).pending, text);
  const result = history(t, { messages: [{ role: "assistant", text }] });
  assert.equal(result.pending, "");
  assert.equal(result.messages[0].text, text);
});
test("ignore an unrelated repaint, a reset, a resize and repeated status changes", () => {
  const history = createHistory();
  const a = screen(["original", "second", "third"]);
  const b = screen(["second", "third", "fourth"]);
  history(a);
  assert.equal(history(b, undefined, true), undefined);
  assert.equal(history(screen(["third", "fourth", "last"], 52)), undefined);
  assert.equal(history(screen(["spinner", "A", "B"], 52)), undefined);
  assert.equal(history(screen(["spinner ...", "A", "B"], 52)), undefined);
  assert.equal(history(screen(["A", "B", "C"], 52)).pending, "spinner ...");
  assert.equal(createHistory()(a), undefined);
});
test("only the latest 1500 displaced rows are kept in memory", () => {
  const history = createHistory();
  let latest;
  for (let i = 0; i <= 1502; i++)
    latest = history(screen(["row " + i, "row " + (i + 1), "row " + (i + 2)]));
  assert.equal(latest.pending.split("\n").length, 1500);
  assert.ok(latest.pending.startsWith("row 2\n"));
  assert.ok(latest.pending.endsWith("row 1501"));
});
test("search maps wide CJK and wrapped lines back to xterm cells", () => {
  const t = term([
    ["abc你好x", false],
    ["yz", true],
  ]);
  const first = findTerminalText(t, "你");
  assert.deepEqual(t.selected, [3, 0, 2]);
  const second = findTerminalText(t, "好xyz", first.start);
  assert.deepEqual(t.selected, [5, 0, 5]);
  assert.equal(second.total, 1);
  assert.equal(terminalText(t, "all"), "abc你好xyz");
});
test("search cycles in both directions and never joins unrelated lines", () => {
  const t = term([
    ["foo foo", false],
    ["bar", false],
  ]);
  const first = findTerminalText(t, "FOO");
  assert.equal(first.index, 1);
  const second = findTerminalText(t, "foo", first.start);
  assert.equal(second.index, 2);
  assert.equal(findTerminalText(t, "foo", second.start).index, 1);
  assert.equal(findTerminalText(t, "foo", first.start, true).index, 2);
  assert.equal(findTerminalText(t, "foobar"), null);
});
