import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const fixture = "https://example.org/docs/intro";
const notes = [
  {
    title: "长文",
    path: "vllm-learning/long.md",
    updated: 1,
    content:
      "# 长文\n\n[外部资料](" +
      fixture +
      ")\n\n" +
      Array.from(
        { length: 90 },
        (_, i) =>
          "第 " +
          i +
          " 段。本段有足够的内容来验证滚动后目录是否保留在视野内。".repeat(4),
      ).join("\n\n"),
  },
  {
    title: "另一篇",
    path: "vllm-learning/other.md",
    updated: 1,
    content: "# 另一篇\n\n另一篇笔记的内容。",
  },
];
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  const page = await browser.newPage({
    serviceWorkers: "block",
    viewport: { width: 1440, height: 960 },
  });
  const errors = [],
    generations = [],
    requests = [];
  page.on("pageerror", (err) => errors.push(err.message));
  try {
    await page.route("**/portal-api/notes**", (r) => {
      const path = new URL(r.request().url()).searchParams.get("path");
      return r.fulfill({
        json: path
          ? notes.find((n) => n.path === path)
          : { state: "available", notes },
      });
    });
    await page.route("**/portal-api/web-reader", (r) => {
      const { url } = r.request().postDataJSON();
      requests.push(url);
      if (url.endsWith("blocked"))
        return r.fulfill({
          status: 502,
          json: { error: "未能读取网页正文，请在原网站查看" },
        });
      return r.fulfill({
        json: {
          url,
          title: "Reference",
          html: '<main><h1>Reference guide</h1><p>Translate this paragraph only.</p><p>Other private context</p><a href="next">Next</a><a href="blocked">Blocked</a><a href="javascript:alert(1)">invalid</a><img src=x onerror="window.UNSAFE=true"><script>window.UNSAFE=true</script></main>',
        },
      });
    });
    await page.route("**/portal-api/generate", (r) => {
      const data = r.request().postDataJSON();
      generations.push(data);
      return r.fulfill({
        json: {
          text:
            data.mode === "notes"
              ? "[参考链接](" + fixture + ")"
              : data.targetLanguage === "auto"
                ? "仅翻译这段文字。"
                : "Ce paragraphe.",
        },
      });
    });
    const button = (name, root = page) =>
      root.getByRole("button", { name, exact: true });
    await page.goto(base + "/notes/");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await button("长文").click();
    await page.getByRole("link", { name: "外部资料" }).click();
    const dialog = page.getByRole("dialog", { name: "网页浏览器" });
    const paragraph = dialog.getByText("Translate this paragraph only.", {
      exact: true,
    });
    await paragraph.waitFor();
    assert.equal(
      await dialog.locator("script,img,iframe,a[href^=javascript]").count(),
      0,
    );
    assert.equal(await page.evaluate(() => window.UNSAFE), undefined);
    assert.equal(page.context().pages().length, 1);
    assert.deepEqual(requests, [fixture]);
    await paragraph.selectText();
    await paragraph.click({ button: "right", position: { x: 24, y: 10 } });
    await button("AI 翻译", dialog).waitFor();
    assert.equal(generations.length, 0);
    await button("AI 翻译", dialog).click();
    await dialog.getByText("仅翻译这段文字。").waitFor();
    assert.deepEqual(generations, [
      {
        mode: "translate",
        prompt: "Translate this paragraph only.",
        targetLanguage: "auto",
      },
    ]);
    await dialog.getByLabel("翻译目标语言").selectOption("fr");
    await dialog.getByText("Ce paragraphe.").waitFor();
    assert.equal(generations.at(-1).targetLanguage, "fr");
    fs.mkdirSync("test-results", { recursive: true });
    await page.screenshot({
      path: "test-results/web-reader-" + engine.name() + ".png",
    });
    await button("关闭译文", dialog).click();
    await dialog.getByRole("link", { name: "Next" }).click();
    await page.waitForFunction(
      () =>
        document.querySelector(".web-reader-bar input").value ===
        "https://example.org/docs/next",
    );
    await paragraph.waitFor();
    assert.equal(requests.at(-1), "https://example.org/docs/next");
    await button("后退", dialog).click();
    await dialog.getByRole("link", { name: "Blocked" }).click();
    await dialog.getByRole("alert").waitFor();
    assert.equal(
      await dialog
        .getByRole("link", { name: "打开原网页" })
        .getAttribute("href"),
      "https://example.org/docs/blocked",
    );
    await button("关闭网页", dialog).click();
    await button("展开聊天").click();
    await page.locator("#note-chat-question").fill("帮我找参考链接");
    await button("发送问题").click();
    await page.getByRole("link", { name: "参考链接" }).click();
    await paragraph.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await button("收起聊天").click();
    await page.evaluate(() => document.fonts.ready);
    const anchor = page
      .locator(".reader-surface p")
      .filter({ hasText: "第 42 段" })
      .first();
    await anchor.evaluate((el) =>
      window.scrollBy({
        top: el.getBoundingClientRect().top - 80,
        behavior: "instant",
      }),
    );
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("portal.notes.progress.v1"))?.[0]?.y >
        1000,
    );
    const directory = page.locator(".notes-directory");
    const rect = await directory.boundingBox();
    assert(rect.y >= 0 && rect.y + rect.height <= 960);
    await button("目录布局").click();
    await button("自由悬浮", directory).click();
    await page.locator(".notes-directory.floating").waitFor();
    const drag = async (element, dx, dy) => {
      const r = await element.boundingBox();
      const x = r.x + r.width / 2,
        y = r.y + r.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      await page.mouse.up();
    };
    const before = await directory.boundingBox();
    await drag(directory.getByRole("heading", { name: "笔记目录" }), 110, 60);
    await drag(directory.locator('[data-edge="se"]'), 100, -50);
    const after = await directory.boundingBox();
    assert(
      Math.abs(after.x - before.x - 110) < 2 &&
        Math.abs(after.y - before.y - 60) < 2,
    );
    assert(
      Math.abs(after.width - before.width - 100) < 2 &&
        Math.abs(after.height - before.height + 50) < 2,
    );
    await button("目录布局").click();
    await button("恢复默认布局", directory).click();
    await page.locator(".notes-directory.docked").waitFor();
    await anchor.evaluate((el) =>
      window.scrollBy({
        top: el.getBoundingClientRect().top - 80,
        behavior: "instant",
      }),
    );
    const restored = async () => {
      await anchor.waitFor();
      await page.waitForFunction(() => {
        const p = [...document.querySelectorAll(".reader-surface p")].find(
          (x) => x.textContent.includes("第 42 段"),
        );
        return p && Math.abs(p.getBoundingClientRect().top - 80) < 3;
      });
    };
    await page.reload();
    await restored();
    await page.goto(base + "/notes/");
    await restored();
    await button("另一篇").click();
    await page.getByText("另一篇笔记的内容。").waitFor();
    await button("长文").click();
    await restored();
    const stored = await page.evaluate(() =>
      localStorage.getItem("portal.notes.progress.v1"),
    );
    assert(!stored.includes("long.md") && !stored.includes("第 42 段"));
    await button("进入阅读模式").click();
    await button("展开目录").click();
    await page.locator(".notes-directory.floating").waitFor();
    await button("收起目录").click();
    await button("打开网页浏览器").click();
    await dialog.getByLabel("网页地址").fill(fixture);
    await button("前往", dialog).click();
    await paragraph.waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    await paragraph.selectText();
    await button("翻译选区", dialog).click();
    await dialog.getByText("仅翻译这段文字。").waitFor();
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await button("关闭网页", dialog).click();
    await button("退出阅读模式").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        engine.name() +
        ": link dialog, translation selection isolation, history, pinned directory and per-note resume",
    );
  } catch (error) {
    console.error("Page errors", errors, "Requests", requests);
    await page.screenshot({
      path: "test-results/web-reader-failure-" + engine.name() + ".png",
    });
    throw error;
  } finally {
    await browser.close();
  }
}
