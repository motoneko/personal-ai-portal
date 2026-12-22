import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const fixture = "https://example.org/docs/intro";
const styledURL = "https://example.org/docs/styled";
const failedURL = "https://example.org/docs/failed";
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
      const { url, asset } = r.request().postDataJSON();
      requests.push(url);
      if (asset === "style") {
        if (url.endsWith("missing.css"))
          return r.fulfill({ status: 415, json: { error: "不可用" } });
        return r.fulfill({
          json: {
            url,
            css: `
          body{color:rgb(18, 52, 86)}
          header{display:flex}h1{font-size:44px}#cards{display:grid;grid-template-columns:1fr 1fr}
          @media(max-width:500px){h1{font-size:27px}#cards{display:block}}
        `,
          },
        });
      }
      if (asset === "image")
        return r.fulfill({
          json: {
            type: "image/svg+xml",
            data: Buffer.from(
              '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20"/></svg>',
            ).toString("base64"),
          },
        });
      if (url === styledURL || url === failedURL)
        return r.fulfill({
          json: {
            url,
            title: "Example docs",
            layout: {
              styles: [
                { url: url === styledURL ? "assets/docs.css" : "missing.css" },
              ],
              images: ["../logo.svg"],
            },
            html: `<header><img alt="Logo" data-image="0"><a href="../learn">Docs</a></header>
          <main><h1>Example guide</h1><div data-anchor="cards"><p>Translate with layout.</p><p>Do not translate this.</p></div>
          <a href="#target">Installation</a>
          <div data-inline="height:1400px"></div><h2 data-anchor="target">Target</h2>
          <input type="radio" data-anchor="first" data-group="tabs" checked><label for="first">First</label>
          <input type="radio" data-anchor="second" data-group="tabs"><label for="second">Second</label>
          <div data-inline="height:1400px"></div>
          <script>window.UNSAFE=true</script><a href="javascript:alert(1)">bad</a><iframe></iframe><input type="password"></main>`,
          },
        });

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
    await page.waitForTimeout(520);
    assert.equal(generations.length, 0);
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
    const originalText = dialog.locator(".web-reader-text");
    const other = originalText.getByText("Other private context");
    const quote = dialog.locator(".web-reader-translation blockquote");
    const beforeRead = generations.length;
    await other.selectText();
    await quote.getByText("Other private context").waitFor();
    await dialog.getByText("Ce paragraphe.").waitFor();
    assert.deepEqual(generations.at(-1), {
      mode: "translate",
      prompt: "Other private context",
      targetLanguage: "fr",
    });
    await dialog.locator(".web-reader-result").selectText();
    await page.waitForTimeout(520);
    assert.equal(generations.length, beforeRead + 1);
    await originalText.getByRole("heading").selectText();
    await button("关闭译文", dialog).click();
    await page.waitForTimeout(520);
    assert.equal(generations.length, beforeRead + 1);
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
    await page.setViewportSize({ width: 1440, height: 960 });
    await button("打开网页浏览器").click();
    const visit = async (url) => {
      await dialog.getByLabel("网页地址").fill(url);
      await button("前往", dialog).click();
    };
    await visit(styledURL);
    const iframe = dialog.locator("iframe");
    await iframe.waitFor();
    assert.equal(await iframe.getAttribute("sandbox"), "allow-scripts");
    const web = dialog.frameLocator("iframe");
    const title = web.getByRole("heading", { name: "Example guide" });
    await title.waitFor();
    assert.equal(
      await title.evaluate((el) => getComputedStyle(el).fontSize),
      "44px",
    );
    assert.equal(
      await title.evaluate((el) => getComputedStyle(el).color),
      "rgb(18, 52, 86)",
    );
    assert.equal(
      await web
        .locator("#cards")
        .evaluate((el) => getComputedStyle(el).display),
      "grid",
    );
    assert.equal(
      await web
        .locator("script, iframe, input[type=password], a[href^=javascript]")
        .count(),
      0,
    );
    assert.equal(await title.evaluate(() => window.origin === "null"), true);
    assert.equal(
      await title.evaluate((el) => el.ownerDocument.defaultView.UNSAFE),
      undefined,
    );
    await web.locator("img[src]").evaluate((el) => el.decode());
    assert.equal(
      await web.locator("img").evaluate((el) => el.naturalWidth),
      40,
    );
    assert(requests.includes("https://example.org/docs/assets/docs.css"));
    assert(requests.includes("https://example.org/logo.svg"));
    const selected = web.getByText("Translate with layout.", { exact: true });
    await selected.selectText();
    await selected.click({ button: "right", position: { x: 15, y: 8 } });
    await button("AI 翻译", dialog).click();
    await dialog.getByText("仅翻译这段文字。").waitFor();
    assert.deepEqual(generations.at(-1), {
      mode: "translate",
      targetLanguage: "auto",
      prompt: "Translate with layout.",
    });
    const panel = dialog.getByRole("complementary", { name: "AI 翻译结果" });
    const split = panel.getByRole("separator", { name: "调整译文宽度" });
    const chooseLayout = async (name) => {
      await button("译文布局", panel).click();
      await button(name, panel).click();
    };
    const beforeCalls = generations.length,
      beforePages = requests.length;
    const original = await panel.boundingBox();
    const webWidth = (await iframe.boundingBox()).width;
    await drag(split, -85, 0);
    const wider = await panel.boundingBox();
    assert(Math.abs(wider.width - original.width - 85) < 2);
    assert(Math.abs((await iframe.boundingBox()).width - webWidth + 85) < 2);
    assert.equal(
      await selected.evaluate(() => getSelection().toString().trim()),
      "Translate with layout.",
    );
    await split.press("ArrowRight");
    assert(Math.abs((await panel.boundingBox()).width - wider.width + 16) < 2);
    await chooseLayout("左侧嵌入");
    const left = await panel.boundingBox();
    assert(left.x + left.width <= (await iframe.boundingBox()).x);
    await drag(split, 55, 0);
    assert(Math.abs((await panel.boundingBox()).width - left.width - 55) < 2);
    await drag(panel.getByRole("heading", { name: "AI 翻译" }), 160, 40);
    await dialog.locator(".web-reader-translation.floating").waitFor();
    const floating = await panel.boundingBox();
    assert(
      Math.abs(floating.x - left.x - 160) < 2 &&
        Math.abs(floating.y - left.y - 40) < 2,
    );
    await drag(panel.locator('[data-edge="se"]'), 35, -55);
    const resized = await panel.boundingBox();
    assert(
      Math.abs(resized.width - floating.width - 35) < 2 &&
        Math.abs(resized.height - floating.height + 55) < 2,
    );
    await button("收起译文", panel).click();
    await button("展开译文", panel).click();
    await panel.getByText("仅翻译这段文字。").waitFor();
    assert.deepEqual(await panel.boundingBox(), resized);
    await chooseLayout("右侧嵌入");
    await button("全屏浏览", dialog).click();
    assert.equal((await panel.boundingBox()).width, resized.width);
    await button("还原窗口", dialog).click();
    assert.equal(generations.length, beforeCalls);
    assert.equal(requests.length, beforePages);
    await button("关闭译文", dialog).click();
    await selected.selectText();
    await button("翻译选区", dialog).click();
    await panel.getByText("仅翻译这段文字。").waitFor();
    assert.equal((await panel.boundingBox()).width, resized.width);
    await chooseLayout("恢复默认布局");
    assert.equal((await panel.boundingBox()).width, original.width);

    const beforeAuto = generations.length;
    const otherWeb = web.getByText("Do not translate this.");
    await button("收起译文", panel).click();
    await otherWeb.selectText();
    await page.waitForTimeout(520);
    await button("展开译文", panel).click();
    await page.waitForTimeout(520);
    assert.equal(generations.length, beforeAuto);
    await title.selectText();
    await otherWeb.selectText();
    await quote.getByText("Do not translate this.").waitFor();
    await panel.getByText("仅翻译这段文字。").waitFor();
    assert.equal(generations.length, beforeAuto + 1);
    assert.equal(generations.at(-1).prompt, "Do not translate this.");

    // Keep the primary button down past the debounce interval. Partial
    // selections must never reach the translator, even when dragging slowly.
    const line = await title.boundingBox();
    await page.mouse.move(line.x + 1, line.y + line.height / 2);
    await page.mouse.down();
    await page.mouse.move(line.x + 100, line.y + line.height / 2, { steps: 5 });
    await page.waitForTimeout(520);
    const part = await title.evaluate(() => getSelection().toString().trim());
    assert(
      part && part !== "Example guide" && part !== "Do not translate this.",
    );
    assert.equal(generations.length, beforeAuto + 1);
    await page.mouse.move(line.x + line.width - 12, line.y + line.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    await quote.getByText("Example guide").waitFor({ timeout: 5000 });
    await panel.getByText("仅翻译这段文字。").waitFor();
    assert.equal(generations.at(-1).prompt, "Example guide");
    await title.selectText();
    await page.waitForTimeout(520);
    assert.equal(generations.length, beforeAuto + 2);
    await button("关闭译文", dialog).click();
    await selected.selectText();
    await page.waitForTimeout(520);
    assert.equal(generations.length, beforeAuto + 2);
    console.log(
      "PASS " +
        engine.name() +
        ": continuous selection translation, manual mode, drag completion, language and cancellation",
    );
    await web.getByText("Installation", { exact: true }).click();
    await web.locator("#target").evaluate(
      (el) =>
        new Promise((resolve, reject) => {
          const start = performance.now();
          function check() {
            const y = el.getBoundingClientRect().top;
            if (y >= 0 && y < 200) return resolve();
            if (performance.now() - start > 3000)
              return reject(new Error("anchor did not move"));
            requestAnimationFrame(check);
          }
          check();
        }),
    );
    await web.getByText("Second", { exact: true }).click();
    assert(await web.locator("#second").isChecked());
    assert(!(await web.locator("#first").isChecked()));
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await title.evaluate((el) => getComputedStyle(el).fontSize),
      "27px",
    );
    await selected.scrollIntoViewIfNeeded();
    await selected.selectText();
    await button("翻译选区", dialog).click();
    await dialog.getByText("仅翻译这段文字。").waitFor();
    const bottom = panel.getByRole("separator", { name: "调整译文高度" });
    await bottom.waitFor();
    const mobile = await panel.boundingBox();
    await drag(bottom, 0, -60);
    const taller = await panel.boundingBox();
    assert(Math.abs(taller.height - mobile.height - 60) < 2);
    assert((await iframe.boundingBox()).height > 120);
    await button("译文布局", panel).click();
    await panel
      .getByRole("slider", { name: "译文窗口高度" })
      .press("ArrowDown");
    await button("译文布局", panel).click();
    assert.equal((await panel.boundingBox()).height, taller.height - 1);
    await page.setViewportSize({ width: 1440, height: 960 });
    await split.waitFor();
    assert.equal((await panel.boundingBox()).width, original.width);
    await page.setViewportSize({ width: 390, height: 844 });
    await bottom.waitFor();
    assert.equal((await panel.boundingBox()).height, taller.height - 1);
    console.log(
      "PASS " +
        engine.name() +
        ": translation panel resizing, docking, selection, collapse, fullscreen and responsive saved layouts",
    );
    // Simulate a slow response that arrives despite cancellation.
    await page.evaluate(() => {
      const originalFetch = window.fetch;
      window.fetch = (url, options) => {
        if (url !== "/portal-api/generate") return originalFetch(url, options);
        window.fetch = originalFetch;
        return new Promise((resolve) => {
          window.finishOldTranslation = () => {
            resolve(Response.json({ text: "过期的译文" }));
            return options.signal.aborted;
          };
        });
      };
    });
    await title.selectText();
    await page.waitForFunction(() => !!window.finishOldTranslation);
    await otherWeb.selectText();
    await quote.getByText("Do not translate this.").waitFor();
    await panel.getByText("仅翻译这段文字。").waitFor();
    assert.equal(
      await page.evaluate(() => window.finishOldTranslation()),
      true,
    );
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    assert.equal(
      await panel.locator(".web-reader-result").innerText(),
      "仅翻译这段文字。",
    );
    assert.equal(await quote.innerText(), "Do not translate this.");
    console.log(
      "PASS " +
        engine.name() +
        ": mobile auto-translation discards late responses",
    );
    await button("关闭译文", dialog).click();
    await button("阅读", dialog).click();
    await dialog.locator(".web-reader-text").waitFor();
    assert.equal(await iframe.count(), 0);
    await button("网页", dialog).click();
    await title.waitFor();
    await web.getByRole("link", { name: "Docs" }).click();
    await paragraph.waitFor();
    assert.equal(requests.at(-1), "https://example.org/learn");
    await button("后退", dialog).click();
    await title.waitFor();
    assert.equal(requests.filter((url) => url.endsWith("docs.css")).length, 1);
    await visit(failedURL);
    await dialog.getByText(/原站样式加载失败/).waitFor();
    await dialog.locator(".web-reader-text").waitFor();
    await button("关闭网页", dialog).click();
    console.log(
      "PASS " +
        engine.name() +
        ": isolated website layout, responsive CSS, images, tabs, anchors, translation and reading fallback",
    );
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
