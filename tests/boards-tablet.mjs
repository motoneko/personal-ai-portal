import { webkit, devices } from "playwright";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import {
  simultaneousStrokes,
  uniformButtons,
  viewportFullscreen,
} from "./board-interaction.mjs";

const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browsers = [],
  contexts = [],
  errors = [];
let project;
async function tablet() {
  // Separate devices have independent input/focus state. Use separate browser
  // processes too, rather than two tabs sharing WebKit's native input state.
  const browser = await webkit.launch({ headless: true });
  browsers.push(browser);
  const context = await browser.newContext({
    ...devices["iPad Pro 11"],
    ...(process.env.PORTAL_TEST_PROXY
      ? { proxy: { server: process.env.PORTAL_TEST_PROXY } }
      : {}),
  });
  contexts.push(context);
  await context.addInitScript(() => {
    const Native = window.WebSocket;
    window.boardSent = [];
    window.boardEvents = [];
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", (event) =>
          window.boardEvents.push(JSON.parse(event.data)),
        );
      }
      send(data) {
        window.boardSent.push(JSON.parse(data));
        super.send(data);
      }
    };
  });
  context.on("page", (page) => {
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        /Content Security Policy|Refused to load/i.test(message.text())
      )
        errors.push(message.text());
    });
  });
  return context;
}
const owner = await tablet(),
  page = await owner.newPage();
async function api(path, method = "GET", data) {
  const response = await owner.request.fetch(
    `${base}/portal-api/boards/${path}`,
    {
      method,
      data,
      headers: { Origin: base, "Content-Type": "application/json" },
    },
  );
  assert.ok(response.ok(), `board API status ${response.status()}`);
  return response.json();
}
async function name(frame, value) {
  const input = frame.getByRole("textbox", { name: "名称", exact: true });
  await input.fill(value);
  await uniformButtons(frame);
  await frame.getByRole("button", { name: "确认", exact: true }).click();
  await input.waitFor({ state: "hidden" });
}
async function saved(frame) {
  await frame
    .getByRole("status")
    .filter({ hasText: /已保存/ })
    .waitFor();
}
async function exported(page) {
  const wait = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出备份", exact: true }).click();
  return JSON.parse(await readFile(await (await wait).path(), "utf8"));
}
try {
  await page.goto(`${base}/draw/`);
  await page
    .locator("#password")
    .fill(
      process.env.PORTAL_TEST_PASSWORD ||
        "preview-only-password-not-for-production",
    );
  await page.locator("#login-form button").click();
  const frame = page.frameLocator('iframe[title="协作白板工作区"]');
  await frame.getByRole("button", { name: "新建项目", exact: true }).click();
  const title = `iPad browser check ${Date.now()}`;
  await name(frame, title);
  project = (await api("projects")).find((p) => p.title === title);
  await frame.getByRole("button", { name: "新建白板", exact: true }).click();
  await name(frame, "一起创作");
  await frame
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  const f = page.frames().find((f) => f.url().endsWith("/draw/workspace"));
  const board = (await api(`projects/${project.id}/boards`))[0];
  const share = await api("shares", "POST", {
    scope: "board",
    target: board.id,
    role: "edit",
    days: 1,
  });
  const guest = await tablet(),
    gp = await guest.newPage();
  await gp.goto(share.url);
  await gp
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  await uniformButtons(f);
  await uniformButtons(gp);
  const ids = await simultaneousStrokes([
    { page, frame: f, observer: gp, x: 330, y: 270, framePaced: true },
    { page: gp, frame: gp, observer: f, x: 430, y: 450, framePaced: true },
  ]);
  await Promise.all([saved(f), saved(gp)]);
  for (const id of ids)
    assert.ok(
      (await exported(gp)).elements.some((e) => e.id === id && !e.isDeleted),
    );

  // Cover browsers lacking element fullscreen, in both the owner's iframe and
  // the friend's standalone sharing page, and measure actual viewport coverage.
  for (const frame of [f, gp])
    await frame.evaluate(() => {
      Element.prototype.requestFullscreen = () =>
        Promise.reject(Error("not available"));
    });
  await f.getByRole("button", { name: "全屏", exact: true }).click();
  await viewportFullscreen(page, f);
  await page.setViewportSize({ width: 1194, height: 834 });
  await viewportFullscreen(page, f);
  await uniformButtons(f);
  await f.getByRole("button", { name: "退出全屏", exact: true }).click();
  await page.locator("iframe.drawing-fullscreen").waitFor({ state: "hidden" });
  await gp.getByRole("button", { name: "全屏", exact: true }).click();
  await viewportFullscreen(gp, gp);
  await gp.setViewportSize({ width: 1194, height: 834 });
  await viewportFullscreen(gp, gp);
  await gp.getByRole("button", { name: "退出全屏", exact: true }).click();
  await gp.setViewportSize({ width: 834, height: 1194 });

  // Native WebKit touch input should not create ink when pen-only mode is on.
  await gp.getByRole("button", { name: "手写笔模式", exact: true }).click();
  await gp.getByTestId("toolbar-freedraw").locator("..").click();
  assert.equal(await gp.getByTestId("toolbar-freedraw").isChecked(), true);
  const original = (await exported(gp)).elements.filter(
    (e) => !e.isDeleted,
  ).length;
  const canvas = await gp.locator("canvas.interactive").boundingBox();
  await gp.touchscreen.tap(canvas.x + 380, canvas.y + 320);
  assert.equal(
    (await exported(gp)).elements.filter((e) => !e.isDeleted).length,
    original,
  );
  assert.equal(
    await gp
      .getByRole("button", { name: "手写笔模式：开", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  await uniformButtons(gp);
  assert.equal(
    await gp.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await mkdir("test-results", { recursive: true });
  await gp.screenshot({ path: "test-results/boards-webkit-ipad.png" });
  await gp.reload();
  await gp
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  for (const id of ids)
    assert.ok(
      (await exported(gp)).elements.some((e) => e.id === id && !e.isDeleted),
    );
  assert.deepEqual(errors, []);
  console.log(
    "PASS WebKit iPad emulation: simultaneous in-progress strokes, persistent scenes, portrait/landscape viewport fullscreen, pen-mode touch exclusion and uniform 44px buttons; physical Pencil remains a device check",
  );
} finally {
  if (project)
    try {
      await api(`projects/${project.id}`, "DELETE");
    } catch {}
  try {
    await owner.request.post(`${base}/portal-api/logout`, {
      data: {},
      headers: { Origin: base },
    });
  } catch {}
  for (const context of contexts) await context.close();
  for (const browser of browsers) await browser.close();
}
