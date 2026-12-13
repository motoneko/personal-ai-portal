import { test } from "node:test";
import assert from "node:assert/strict";
import { inMenuCone } from "../web/claude-menu-aim.mjs";
test("submenu safe cone admits diagonals, rejects vertical/away movement", () => {
  const rect = { left: 300, right: 550, top: 100, bottom: 310 },
    origin = { x: 100, y: 120 };
  assert.equal(inMenuCone(origin, { x: 240, y: 210 }, rect, "right"), true);
  assert.equal(inMenuCone(origin, { x: 100, y: 170 }, rect, "right"), false);
  assert.equal(inMenuCone(origin, { x: 90, y: 140 }, rect, "right"), false);
  assert.equal(inMenuCone(origin, { x: 180, y: 300 }, rect, "right"), false);
});
test("left-opening menus mirror safe cone and reject missing geometry", () => {
  const rect = { left: 10, right: 260, top: 100, bottom: 310 },
    origin = { x: 450, y: 120 };
  assert.equal(inMenuCone(origin, { x: 320, y: 210 }, rect, "left"), true);
  assert.equal(inMenuCone(origin, { x: 460, y: 120 }, rect, "left"), false);
  assert.equal(inMenuCone(null, { x: 320, y: 210 }, rect, "left"), false);
});
