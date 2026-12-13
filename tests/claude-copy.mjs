import { test } from "node:test";
import assert from "node:assert/strict";
import { findTerminalText, terminalText } from "../web/claude-copy.mjs";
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
