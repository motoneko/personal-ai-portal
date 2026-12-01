import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import {
  simultaneousStrokes,
  uniformButtons,
  viewportFullscreen,
} from "./board-interaction.mjs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH,
  args: ["--no-sandbox"],
});
const contexts = [],
  errors = [],
  external = [];
let projectID;
async function context(options = {}) {
  const c = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    ...(process.env.PORTAL_TEST_PROXY
      ? { proxy: { server: process.env.PORTAL_TEST_PROXY } }
      : {}),
    ...options,
  });
  contexts.push(c);
  await c.addInitScript(() => {
    const Native = window.WebSocket;
    window.boardEvents = [];
    window.boardSent = [];
    window.boardSockets = [];
    window.WebSocket = class extends Native {
      send(data) {
        window.boardSent.push(JSON.parse(data));
        super.send(data);
      }
      constructor(...args) {
        super(...args);
        window.boardSockets.push(this);
        this.addEventListener("message", (e) => {
          try {
            window.boardEvents.push(JSON.parse(e.data));
          } catch {}
        });
      }
    };
  });
  c.on("page", (p) => {
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error" && m.text().includes("Content Security Policy"))
        errors.push(m.text());
    });
    p.on("request", (r) => {
      if (
        new URL(r.url()).protocol.startsWith("http") &&
        !r.url().startsWith(base)
      )
        external.push(r.url());
    });
  });
  return c;
}
const owner = await context(),
  p = await owner.newPage();
async function api(path, method = "GET", body, c = owner) {
  const r = await c.request.fetch(base + "/portal-api/boards/" + path, {
    method,
    headers: { Origin: base, "Content-Type": "application/json" },
    data: body,
  });
  assert.ok(r.ok(), `API ${path}: ${r.status()} ${await r.text()}`);
  return r.json();
}
async function inputDialog(frame, title) {
  const input = frame.getByRole("textbox", { name: "名称", exact: true });
  await input.fill(title);
  await frame.getByRole("button", { name: "确认", exact: true }).click();
  // Clicking starts an async mutation. Wait for its dialog to close before
  // navigating, drawing, or deliberately cutting the network.
  await input.waitFor({ state: "hidden" });
}
async function wire(frame, type, predicate) {
  await frame.waitForFunction(
    ([kind, needle]) =>
      window.boardEvents.some(
        (m) =>
          m.type === kind &&
          (m.elements || []).some((e) =>
            needle === "draw"
              ? e.type === "freedraw" && !e.isDeleted
              : e.id === needle,
          ),
      ),
    [type, predicate],
  );
}
async function stroke(page, frame, x = 450, y = 280) {
  await frame.locator(".excalidraw").waitFor();
  await frame.locator(".excalidraw").click({ position: { x, y } });
  await page.keyboard.press("p");
  const canvas = frame.locator("canvas.interactive");
  const box = await canvas.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + x, box.y + y);
  await page.mouse.down();
  await page.mouse.move(box.x + x + 130, box.y + y + 70, { steps: 12 });
  await page.mouse.up();
}
async function waitSaved(frame) {
  await frame
    .getByRole("status")
    .filter({ hasText: /已保存/ })
    .waitFor();
}
try {
  await p.goto(base + "/draw/");
  await p
    .locator("#password")
    .fill(
      process.env.PORTAL_TEST_PASSWORD ||
        "preview-only-password-not-for-production",
    );
  await p.locator("#login-form button").click();
  const iframe = p.frameLocator('iframe[title="协作白板工作区"]');
  await iframe.getByRole("button", { name: "新建项目", exact: true }).click();
  const title = "朋友的画室 " + Date.now();
  await inputDialog(iframe, title);
  projectID = (await api("projects")).find((x) => x.title === title).id;
  await iframe.getByRole("button", { name: "新建白板", exact: true }).click();
  await inputDialog(iframe, "周末一起画");
  await iframe
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  const f = p.frames().find((x) => x.url().endsWith("/draw/workspace"));
  const board = (await api(`projects/${projectID}/boards`))[0];
  await stroke(p, f);
  await waitSaved(f);
  await wire(f, "ack", "draw");
  await f.getByRole("button", { name: "分享白板", exact: true }).click();
  await f.getByRole("button", { name: "生成分享链接", exact: true }).click();
  const shareURL = await f
    .getByRole("textbox", { name: "分享链接", exact: true })
    .inputValue();
  assert.match(shareURL, /#([a-f0-9]{64})$/);
  await f
    .getByRole("dialog")
    .getByRole("button", { name: "完成", exact: true })
    .click();
  const guest = await context(),
    gp = await guest.newPage();
  await gp.goto(shareURL);
  await gp
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  assert.equal(new URL(gp.url()).hash, "");
  assert.equal(await gp.locator(".module-nav").count(), 0);
  assert.doesNotMatch(
    await gp.locator("body").innerText(),
    /Obsidian|量化工作台|额度看板|Codex/,
  );
  await wire(gp, "snapshot", "draw");
  await uniformButtons(f);
  await uniformButtons(gp);
  const liveIDs = await simultaneousStrokes([
    { page: p, frame: f, observer: gp },
    { page: gp, frame: gp, observer: f, x: 600, y: 420 },
  ]);
  await Promise.all([waitSaved(f), waitSaved(gp)]);
  const before = await f.evaluate(
    () => window.boardEvents.filter((m) => m.type === "patch").length,
  );
  await stroke(gp, gp, 430, 330);
  await waitSaved(gp);
  await f.waitForFunction(
    (n) => window.boardEvents.filter((m) => m.type === "patch").length > n,
    before,
  );
  const incoming = await f.evaluate(
    () =>
      window.boardEvents
        .filter((m) => m.type === "patch")
        .flatMap((m) => m.elements || [])
        .filter((e) => e.type === "freedraw")
        .at(-1).id,
  );
  await wire(f, "patch", incoming);
  // Changes flow in the other direction too, without refreshing either participant.
  const guestPatches = await gp.evaluate(
    () => window.boardEvents.filter((m) => m.type === "patch").length,
  );
  await stroke(p, f, 600, 400);
  await waitSaved(f);
  await gp.waitForFunction(
    (n) => window.boardEvents.filter((m) => m.type === "patch").length > n,
    guestPatches,
  );
  // Reproduce a slow nickname save: going offline before this completes used
  // to leave the modal over the canvas and prevent the offline stroke entirely.
  await gp.route("**/api/session", async (route) => {
    if (route.request().method() === "PATCH")
      await new Promise((resolve) => setTimeout(resolve, 250));
    await route.continue();
  });
  await gp.getByRole("button", { name: "昵称：访客", exact: true }).click();
  await inputDialog(gp, "画友");
  await gp.getByRole("button", { name: "昵称：画友", exact: true }).waitFor();
  await gp.unroute("**/api/session");
  await f
    .locator(".collaborator-count")
    .filter({ hasText: "2 人在线" })
    .waitFor();
  // Offline strokes stay in memory and are uploaded on reconnect, without overwriting the other participant.
  await guest.setOffline(true);
  await gp.evaluate(() => window.boardSockets.at(-1).close());
  await gp.getByRole("status").filter({ hasText: /离线/ }).waitFor();
  const offlineBaseline = await f.evaluate(
    () => window.boardEvents.filter((m) => m.type === "patch").length,
  );
  await stroke(gp, gp, 650, 450);
  await gp
    .getByRole("status")
    .filter({ hasText: /离线 · 修改暂存在当前页面/ })
    .waitFor();
  await guest.setOffline(false);
  await waitSaved(gp);
  await f.waitForFunction(
    (n) => window.boardEvents.filter((m) => m.type === "patch").length > n,
    offlineBaseline,
  );
  // Force a network reconnect; a fresh snapshot must preserve committed strokes.
  const snapshots = await gp.evaluate(
    () => window.boardEvents.filter((m) => m.type === "snapshot").length,
  );
  await gp.evaluate(() => window.boardSockets.at(-1).close());
  await gp.waitForFunction(
    (n) => window.boardEvents.filter((m) => m.type === "snapshot").length > n,
    snapshots,
  );
  await wire(gp, "snapshot", incoming);
  await f.getByRole("button", { name: "全屏", exact: true }).click();
  await f.getByRole("button", { name: "退出全屏", exact: true }).waitFor();
  await f.getByRole("button", { name: "退出全屏", exact: true }).click();
  const downloaded = gp.waitForEvent("download");
  await gp.getByRole("button", { name: "导出备份", exact: true }).click();
  const download = await downloaded;
  assert.match(download.suggestedFilename(), /\.excalidraw$/);
  const exported = JSON.parse(await readFile(await download.path(), "utf8"));
  for (const id of liveIDs)
    assert.ok(exported.elements.some((e) => e.id === id && !e.isDeleted));
  // Project-level sharing grants access to future boards, but not unrelated projects.
  const shared = await api("shares", "POST", {
    scope: "project",
    target: projectID,
    role: "edit",
    days: 7,
  });
  const projectContext = await context(),
    projectPage = await projectContext.newPage();
  await projectPage.goto(shared.url);
  await projectPage
    .getByRole("button", { name: "新建白板", exact: true })
    .click();
  await inputDialog(projectPage, "朋友添加的白板");
  await projectPage
    .getByRole("status")
    .filter({ hasText: /已同步/ })
    .waitFor();
  assert.equal((await api(`projects/${projectID}/boards`)).length, 2);
  const read = await api("shares", "POST", {
    scope: "board",
    target: board.id,
    role: "view",
    days: 1,
  });
  const ro = await context(),
    rp = await ro.newPage();
  await rp.goto(read.url);
  await rp.getByRole("status").filter({ hasText: /只读/ }).waitFor();
  assert.equal(
    await rp.getByRole("button", { name: "手写笔模式", exact: true }).count(),
    0,
  );
  assert.equal(
    await rp.getByRole("button", { name: "分享白板", exact: true }).count(),
    0,
  );
  // Fullscreen fallback works inside an iframe on browsers without the Fullscreen API.
  await f.evaluate(() => {
    Element.prototype.requestFullscreen = () =>
      Promise.reject(Error("unavailable"));
  });
  await f.getByRole("button", { name: "全屏", exact: true }).click();
  await p.locator("iframe.drawing-fullscreen").waitFor();
  await viewportFullscreen(p, f);
  await f.getByRole("button", { name: "退出全屏", exact: true }).click();
  await p.locator("iframe.drawing-fullscreen").waitFor({ state: "hidden" });
  await mkdir("test-results", { recursive: true });
  await p.screenshot({
    path: "test-results/boards-desktop.png",
    fullPage: true,
  });
  await gp.setViewportSize({ width: 820, height: 1180 });
  await gp.getByRole("button", { name: "手写笔模式", exact: true }).waitFor();
  // Exercise real browser pen events and pressure through Chromium's input pipeline.
  const pen = await guest.newCDPSession(gp);
  const box = await gp.locator("canvas.interactive").boundingBox();
  await gp.keyboard.press("p");
  await pen.send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x + 350,
    y: box.y + 250,
    pointerType: "pen",
  });
  await pen.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x + 350,
    y: box.y + 250,
    button: "left",
    buttons: 1,
    clickCount: 1,
    pointerType: "pen",
    force: 0.3,
  });
  for (let i = 1; i <= 8; i++)
    await pen.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x + 350 + i * 12,
      y: box.y + 250 + i * 6,
      button: "left",
      buttons: 1,
      pointerType: "pen",
      force: 0.3 + i * 0.06,
    });
  await pen.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x + 446,
    y: box.y + 298,
    button: "left",
    buttons: 0,
    clickCount: 1,
    pointerType: "pen",
    force: 0,
  });
  await waitSaved(gp);
  await gp.waitForFunction(() =>
    window.boardEvents.some((m) =>
      (m.elements || []).some(
        (e) =>
          e.type === "freedraw" &&
          e.simulatePressure === false &&
          e.pressures?.some((x) => x > 0 && x < 1),
      ),
    ),
  );
  assert.equal(
    await gp
      .getByRole("button", { name: "手写笔模式：开", exact: true })
      .getAttribute("aria-pressed"),
    "true",
    "native pen input must automatically enable the matching pen-mode control",
  );
  async function sceneSize() {
    const pending = gp.waitForEvent("download");
    await gp.getByRole("button", { name: "导出备份", exact: true }).click();
    const data = JSON.parse(
      await readFile(await (await pending).path(), "utf8"),
    );
    return data.elements.filter((e) => !e.isDeleted).length;
  }
  const beforeTouch = await sceneSize();
  await pen.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { x: box.x + 400, y: box.y + 400, id: 1, radiusX: 25, radiusY: 25 },
    ],
  });
  for (let i = 1; i <= 12; i++)
    await pen.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: box.x + 400 + i * 5,
          y: box.y + 400 + i * 3,
          id: 1,
          radiusX: 25,
          radiusY: 25,
        },
      ],
    });
  await pen.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  assert.equal(
    await sceneSize(),
    beforeTouch,
    "finger/palm touch must not add ink in pen mode",
  );
  await gp.screenshot({
    path: "test-results/boards-tablet.png",
    fullPage: true,
  });
  await gp.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await gp.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await gp.screenshot({
    path: "test-results/boards-mobile.png",
    fullPage: true,
  });
  const boardShare = (await api(`shares?scope=board&target=${board.id}`)).find(
    (s) => s.role === "edit",
  );
  await api(`shares/${boardShare.id}`, "DELETE");
  await gp
    .getByRole("heading", { name: "无法继续访问" })
    .waitFor({ timeout: 20000 });
  assert.equal(await gp.locator("canvas").count(), 0);
  assert.equal(
    (await guest.request.get(base + "/portal-api/boards/projects")).status(),
    401,
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log(
    "PASS project/board management, share scopes, simultaneous growing strokes BEFORE pointerup, reconnect, export, read-only access, viewport fullscreen, uniform buttons, tablet pen pressure, mobile, revocation and local assets",
  );
} finally {
  if (projectID)
    try {
      await api(`projects/${projectID}`, "DELETE");
    } catch {}
  try {
    await owner.request.post(base + "/portal-api/logout", {
      data: {},
      headers: { Origin: base },
    });
  } catch {}
  for (const c of contexts) await c.close();
  await browser.close();
}
