import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const url = base + "/notes/";
const path = "资料/长文.md";
const other = "vllm-learning/another.md";
const key = "portal.notes.progress.v1";
const body = Array.from({ length: 70 }, (_, i) =>
  [
    i === 36 ? "```mermaid\nflowchart TD\n A-->B\n B-->C\n```\n\n" : "",
    "第 " + i + " 段。",
    "在长文的不同段落中阅读，记录笔记停留位置。".repeat(6),
    i === 36
      ? " [查看资料](https://example.org/a) [第二份资料](https://example.org/b)"
      : "",
  ].join(""),
).join("\n\n");
fs.mkdirSync("test-results", { recursive: true });
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 960 },
    serviceWorkers: "block",
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(15000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  let prefix = "",
    removed = false,
    requests = 0;
  try {
    await p.route("**/portal-api/notes**", (r) => {
      const notes = [
        {
          path,
          title: "长文",
          updated: 1,
          content: "# 笔记\n\n" + prefix + "$L \\times d$\n\n" + body,
        },
      ];
      if (!removed)
        notes.push({
          path: other,
          title: "另一篇",
          updated: 2,
          content: "# 另一篇正文",
        });
      const wanted = new URL(r.request().url()).searchParams.get("path");
      return r.fulfill({
        json: wanted
          ? notes.find((x) => x.path === wanted)
          : { state: "available", notes: notes.map(({ content, ...n }) => n) },
      });
    });
    await p.route("**/portal-api/web-reader", (r) => {
      requests++;
      const url = r.request().postDataJSON().url;
      return r.fulfill({
        json: {
          url,
          title: url.endsWith("b") ? "另一份资料" : "参考文档",
          html:
            "<main><h1>参考文档</h1>" +
            "<p>独立滚动网页，保留笔记阅读位置。</p>".repeat(90) +
            "</main>",
        },
      });
    });
    const click = (name, root = p) =>
      root.getByRole("button", { name, exact: true }).click();
    const para = p
      .locator(".reader-surface p")
      .filter({ hasText: "第 36 段。" })
      .first();
    async function place() {
      await para.waitFor();
      await p.evaluate(() => document.fonts.ready);
      const jump = () =>
        para.evaluate((el) =>
          scrollBy({
            top: el.getBoundingClientRect().top - 90,
            behavior: "instant",
          }),
        );
      await jump();
      await p.locator(".reader-surface .note-diagram-scroll img").waitFor();
      await jump();
      await p.waitForFunction((key) => {
        const m = JSON.parse(localStorage.getItem(key))?.[0];
        return m?.block && m.y === scrollY && m.y > 1000;
      }, key);
    }
    async function resumed() {
      await para.waitFor();
      await p.locator(".reader-surface .note-diagram-scroll img").waitFor();
      await p.waitForFunction(() => {
        const el = [...document.querySelectorAll(".reader-surface p")].find(
          (p) => p.textContent.includes("第 36 段。"),
        );
        return el && Math.abs(el.getBoundingClientRect().top - 90) < 3;
      });
    }
    await p.goto(url + "?note=" + encodeURIComponent(path));
    await p
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await p.locator("#login-form button").click();
    await place();
    await p.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
    await click("首页", p.locator(".module-nav"));
    await p.waitForURL(base + "/");
    prefix = "在前面新插入一段。\n\n".repeat(8);
    await p.getByRole("link", { name: "翻翻笔记", exact: true }).click();
    await resumed();
    assert(
      await p.locator(".note-item button[title='" + path + "']").isVisible(),
    );
    const stored = await p.evaluate((key) => localStorage.getItem(key), key);
    assert(!stored.includes("长文") && !stored.includes("第 36 段"));
    await click("进入阅读模式");
    await place();
    await p.goto(url);
    await resumed();
    await p.getByRole("button", { name: "退出阅读模式" }).waitFor();
    await p.getByRole("link", { name: "查看资料", exact: true }).click();
    const win = p.getByRole("dialog", { name: "网页浏览器" });
    await win.locator(".web-reader-text").waitFor();
    assert.equal(await win.evaluate((e) => e.matches(":modal")), false);
    const drag = async (el, dx, dy) => {
      const r = await el.boundingBox();
      const x = r.x + r.width / 2,
        y = r.y + r.height / 2;
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + dx, y + dy, { steps: 8 });
      await p.mouse.up();
    };
    const before = await win.boundingBox();
    await drag(win.locator(".web-window-grip"), -190, 38);
    const moved = await win.boundingBox();
    assert(
      Math.abs(moved.x - before.x + 190) < 2 &&
        Math.abs(moved.y - before.y - 38) < 2,
    );
    await drag(win.locator(".web-window-edge[data-edge=se]"), -100, -60);
    const smaller = await win.boundingBox();
    assert(
      Math.abs(smaller.width - moved.width + 100) < 2 &&
        Math.abs(smaller.height - moved.height + 60) < 2,
    );
    await click("全屏浏览", win);
    await click("还原窗口", win);
    assert.deepEqual(await win.boundingBox(), smaller);
    await click("并排阅读", win);
    await p.waitForFunction(
      () =>
        document.querySelector(".note-reader").getBoundingClientRect().right <=
        document.querySelector(".note-web-reader").getBoundingClientRect().left,
    );
    await p.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(done)),
        ),
    );
    assert(Math.abs((await para.boundingBox()).y - 90) < 30);
    await p.screenshot({
      path: "test-results/notes-compare-" + engine.name() + ".png",
    });
    const lastY = await p.evaluate(() => scrollY);
    await win
      .locator(".web-reader-scroll")
      .evaluate((e) => (e.scrollTop = 320));
    assert.equal(await p.evaluate(() => scrollY), lastY);
    await p.mouse.move(200, 500);
    await p.mouse.wheel(0, 240);
    await p.waitForFunction((y) => scrollY > y + 120, lastY);
    assert.equal(
      await win.locator(".web-reader-scroll").evaluate((e) => e.scrollTop),
      320,
    );
    assert.equal(requests, 1);
    await p.getByRole("link", { name: "第二份资料" }).click();
    await win.locator(".web-window-grip").getByText("另一份资料").waitFor();
    assert.equal(requests, 2);
    await click("恢复悬浮", win);
    assert.deepEqual(await win.boundingBox(), smaller);
    await p.keyboard.press("Escape");
    await win.waitFor({ state: "hidden" });
    await click("退出阅读模式");
    await p.setViewportSize({ width: 390, height: 844 });
    await place();
    await p.goto(url + "?note=" + encodeURIComponent(other));
    await p.getByRole("heading", { name: "另一篇正文" }).waitFor();
    await p.waitForFunction(
      (key) => JSON.parse(localStorage.getItem(key))?.length === 2,
      key,
    );
    removed = true;
    await p.goto(url);
    await resumed();
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        engine.name() +
        ": return through navigation, changed paragraphs, reading mode, Mermaid, resizable nonmodal browser, split reading, mobile and deleted-note fallback",
    );
  } catch (e) {
    await p.screenshot({
      path: "test-results/resume-error-" + engine.name() + ".png",
    });
    console.error(
      engine.name(),
      await p.evaluate(
        (key) => ({
          stored: JSON.parse(localStorage.getItem(key))?.[0],
          y: scrollY,
          anchor: [...document.querySelectorAll(".reader-surface p")]
            .find((p) => p.textContent.includes("第 36 段。"))
            ?.getBoundingClientRect().top,
        }),
        key,
      ),
      errors,
    );
    throw e;
  } finally {
    await browser.close();
  }
}
