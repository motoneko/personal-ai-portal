import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(base);
await page
  .locator("#password")
  .fill(
    process.env.PORTAL_TEST_PASSWORD ||
      "preview-only-password-not-for-production",
  );
await page.locator("#login-form button").click();

await page.locator(".cards .destination").first().waitFor();
assert.equal(await page.locator(".cards .destination").count(), 5);
assert.deepEqual(
  (
    await page
      .locator(".cards .destination")
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("href")))
  ),
  ["/rooms/", "/agy/", "/codex/", "/translate/", "/notes/"],
);
await page.goto(base + "/translate/");
let translationRequest;
await page.route("**/portal-api/generate", async (route) => {
  translationRequest = route.request().postDataJSON();
  await route.fulfill({ json: { text: "Hello, world." } });
});
await page.locator("#translation-source").fill("你好，世界。");
await page.getByRole("button", { name: "翻译", exact: true }).click();
await page.locator(".translation-result").waitFor();
assert.equal(translationRequest.targetLanguage, "auto");
assert.equal(translationRequest.mode, "translate");
assert.equal(
  await page.locator(".translation-result").textContent(),
  "Hello, world.",
);
await page.getByRole("combobox", { name: "目标语言" }).click();
await page.getByRole("option", { name: "日语", exact: true }).click();
await page.getByRole("button", { name: "翻译", exact: true }).click();
await page.locator(".translation-result").waitFor();
assert.equal(translationRequest.targetLanguage, "ja");
await page.unroute("**/portal-api/generate");
await page.goto(base);
fs.mkdirSync("test-results", { recursive: true });
await page.screenshot({
  path: "test-results/home-desktop.png",
  fullPage: true,
});
for (const path of [
  "draw",
  "quant",
  "codex",
  "notes",
  "chat",
  "tools",
  "status",
  "quota",
]) {
  assert.ok(
    await page.locator(`a[href="/${path}/"]`).count(),
    `missing ${path} entry`,
  );
}
assert.equal(
  await page.locator('a[href="/read/"], a[href="/lab/"]').count(),
  0,
);
assert.ok(
  (await page
    .locator(".island-shell")
    .evaluate((el) => el.getBoundingClientRect().width)) <= 1160,
);
await page.getByRole("link", { name: "安装到手机", exact: true }).click();
await page.getByRole("heading", { name: "把栖站放到主屏幕" }).waitFor();
assert.equal(
  await page.getByRole("button", { name: "通过 TestFlight 安装" }).count(),
  0,
);
assert.ok(await page.getByText("在 iPhone 上安装", { exact: true }).count());
const manifest = await page.evaluate(
  async () => await (await fetch("/portal-assets/manifest.webmanifest")).json(),
);
assert.equal(manifest.display, "standalone");
assert.equal(manifest.start_url, "/");
assert.ok(manifest.icons.some((icon) => icon.sizes === "192x192"));
assert.ok(manifest.icons.some((icon) => icon.sizes === "512x512"));
await page.evaluate(() => navigator.serviceWorker.ready);
await page.reload();
await page.getByRole("heading", { name: "把栖站放到主屏幕" }).waitFor();
assert.equal(
  await page.evaluate(() => !!navigator.serviceWorker.controller),
  true,
);
assert.deepEqual(await page.evaluate(() => caches.keys()), []);
await context.setOffline(true);
await page.goto(base + "/notes/");
await page.getByRole("heading", { name: "小岛正在等待网络" }).waitFor();
await context.setOffline(false);
await page.goto(base + "/ios/");
await page.getByRole("heading", { name: "把栖站放到主屏幕" }).waitFor();
await page.setViewportSize({ width: 390, height: 844 });
assert.equal(
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  false,
);
await page.screenshot({
  path: "test-results/ios-install-mobile.png",
  fullPage: true,
});
await page.setViewportSize({ width: 1440, height: 1100 });
await page.goto(base + "/tools/");
assert.equal(
  await page
    .locator(".page-tools")
    .evaluate((el) => el.getBoundingClientRect().width),
  1440,
);
await page.locator("#json-input").fill('{"test":1}');
await page.locator("#json-format").click();
assert.match(await page.locator("#json-output").innerText(), /"test": 1/);
await page.locator("#timestamp").fill("0");
await page.locator("#time-convert").click();
assert.match(await page.locator("#time-output").innerText(), /1970/);
await page.locator("#diff-a").fill("before\n");
await page.locator("#diff-b").fill("after\n");
await page.locator("#diff-run").click();
assert.equal(await page.locator(".diff-add").count(), 1);
await page.locator("#qr-input").fill("https://example.com");
await page.locator("#qr-run").click();
assert.equal(await page.locator("#qr-canvas").getAttribute("width"), "240");
await page.goto(base + "/chat/");
await page.locator("#chat-input").waitFor();
assert.ok(
  await page
    .locator(".page-chat")
    .evaluate((el) => el.getBoundingClientRect().width > 1160),
);
assert.deepEqual(
  (await page.locator(".module-nav button").allTextContents()).slice(1, 7),
  ["协作房间", "agy 遥控台", "Codex 遥控台", "Claude 遥控台", "AI 翻译", "Obsidian 笔记"],
);
// A CDN error document must never reach JSON.parse or remove the user's draft.
for (const scenario of [
  {
    status: 502,
    contentType: "text/html",
    body: "<!DOCTYPE html><html>gateway failure <script>window.API_XSS=true</script></html>",
    message: "服务暂时不可用（HTTP 502）",
  },
  {
    status: 200,
    contentType: "text/html",
    body: "<!DOCTYPE html><html>login page</html>",
    message: "接口返回异常（HTTP 200）",
  },
  {
    status: 200,
    contentType: "application/json",
    body: "{broken",
    message: "接口返回异常（HTTP 200）",
  },
  {
    status: 503,
    contentType: "application/json",
    body: JSON.stringify({ error: "AI 服务暂不可用，请检查账号状态" }),
    message: "AI 服务暂不可用，请检查账号状态",
  },
  {
    status: 502,
    contentType: "application/json",
    body: JSON.stringify({
      error: { message: "<!doctype html>internal diagnostic" },
    }),
    message: "服务暂时不可用（HTTP 502）",
  },
]) {
  let calls = 0;
  const handler = (r) => {
    calls++;
    assert.equal(r.request().headers().accept, "application/json");
    return r.fulfill(scenario);
  };
  await page.route("**/portal-api/generate", handler);
  const draft = "失败后保留的输入 " + scenario.contentType + scenario.status;
  await page.locator("#chat-input").fill(draft);
  await page.locator("#send").click();
  await page.getByText(scenario.message, { exact: false }).waitFor();
  await page.waitForFunction(
    (expected) => document.querySelector("#chat-input").value === expected,
    draft,
  );
  assert.equal(await page.locator("#chat-input").inputValue(), draft);
  assert.equal(await page.locator(".bubble.assistant").count(), 0);
  assert.equal(calls, 1, "failed generation must not retry silently");
  assert.equal(await page.evaluate(() => window.API_XSS), undefined);
  assert.ok(
    !(await page.locator("body").innerText()).includes("Unexpected token"),
  );
  await page.unroute("**/portal-api/generate", handler);
}
// Model calls are mocked for UI coverage; production smoke tests use the real upstream separately.
await page.route("**/portal-api/models", (r) =>
  r.fulfill({ json: { data: [{ id: "test-model" }] } }),
);
await page.route("**/portal-api/generate", (r) =>
  r.fulfill({
    json: {
      text: "# Browser test response\n\n**bold**\n\n| A | B |\n|---|---|\n|1|2|\n\n```python\nprint(1)\n```\n\n$x^2$\n\n<script>window.XSS=true</script>",
    },
  }),
);
await page.locator("#chat-input").fill("browser test conversation");
await page.locator("#send").click();
await page.locator(".bubble.assistant").waitFor();
await page.locator(".bubble.assistant h1").waitFor();
assert.equal(await page.locator(".bubble.assistant table").count(), 1);
assert.equal(await page.locator(".bubble.assistant .katex").count(), 1);
await page
  .locator(".bubble.assistant")
  .getByRole("button", { name: "复制代码" })
  .waitFor();
assert.equal(await page.evaluate(() => window.XSS), undefined);
await page.reload();
await page.locator("[data-chat]").first().click();
assert.match(
  await page.locator("#messages").innerText(),
  /Browser test response/,
);
await page.locator("#chat-input").fill("my saved prompt");
await page.locator("#save-prompt").click();
await page.locator("[data-prompt]").first().waitFor();
await page.goto(base + "/notes/");
await page.getByText("等待连接笔记库", { exact: true }).waitFor();
for (const retired of ["read", "lab"]) {
  await page.goto(base + "/" + retired + "/");
  assert.equal(new URL(page.url()).pathname, "/notes/");
}
// The real file/search boundary is covered by Go tests; deterministic notes exercise the reader UI.
const sampleCode =
  'def example():\n    print("<script>window.CODE_XSS=true</script>")\n    return "' +
  "long_value_".repeat(45) +
  '"';
const noteTitle =
  "long_unbroken_notebook_title_for_mobile_reading_regression_2026";
await page.route("**/portal-api/notes*", (r) => {
  const u = new URL(r.request().url());
  if (u.searchParams.has("path"))
    return r.fulfill({
      json: {
        path: "vllm-learning/" + noteTitle + ".md",
        title: noteTitle,
        updated: 1700000000,
        content:
          '# 阅读验收\n\n**安静地研究**。\n\n<script>window.XSS=true</script><img src="https://external.invalid/track.png" onerror="window.XSS=true">\n\n[外部链接](https://example.com) [下一篇](next.md) [恶意](javascript:alert(1))' +
          "\n\n```python\n" +
          sampleCode +
          "\n```\n\n```unknown-lang\nraw <tag> & value\n```",
      },
    });
  return r.fulfill({
    json: {
      state: "available",
      notes:
        u.searchParams.get("q") === "无结果"
          ? []
          : [
              {
                path: "vllm-learning/" + noteTitle + ".md",
                title: noteTitle,
                updated: 1700000000,
                excerpt: u.searchParams.get("q") ? "安静地研究" : undefined,
              },
              {
                path: "研究/extra.md",
                title: "其他目录笔记",
                updated: 1700000000,
              },
            ],
    },
  });
});
await page.reload();
await page.locator(".notes-folder").first().waitFor();
assert.equal(
  (await page
    .locator(".notes-folder")
    .filter({ has: page.locator("summary", { hasText: "vllm-learning" }) })
    .getAttribute("open")) !== null,
  true,
);
assert.equal(
  await page
    .locator(".notes-folder")
    .filter({ has: page.locator("summary", { hasText: "研究" }) })
    .getAttribute("open"),
  null,
);
await page.getByRole("button", { name: noteTitle, exact: true }).click();
await page.getByRole("heading", { name: "阅读验收" }).waitFor();
assert.equal(
  await page
    .locator(".markdown-note img, .markdown-note script, .markdown-note iframe")
    .count(),
  0,
);
assert.equal(await page.evaluate(() => window.XSS), undefined);
assert.equal(
  await page.getByRole("link", { name: "下一篇" }).getAttribute("href"),
  "/notes/?note=" + encodeURIComponent("vllm-learning/next.md"),
);
assert.equal(await page.locator(".note-code-block").count(), 2);
assert.match(
  await page.locator(".note-code-block figcaption").first().innerText(),
  /python/,
);
assert.equal(
  (await page.locator(".note-code-block code").first().textContent()).trimEnd(),
  sampleCode,
);
assert.equal(await page.evaluate(() => window.CODE_XSS), undefined);
await context.grantPermissions(["clipboard-read", "clipboard-write"]);
await page
  .getByRole("button", { name: "复制代码", exact: true })
  .first()
  .click();
assert.equal(
  (await page.evaluate(() => navigator.clipboard.readText())).trimEnd(),
  sampleCode,
);
assert.equal(
  await page
    .locator(".page-notes")
    .evaluate((el) => el.getBoundingClientRect().width),
  1440,
);
await page.getByRole("button", { name: "显示设置", exact: true }).click();
for (const [id, value] of [
  ["fontSize", "24"],
  ["lineHeight", "2.2"],
  ["width", "760"],
  ["padding", "32"],
  ["paragraphGap", "30"],
  ["letterSpacing", "1"],
  ["codeSize", "20"],
  ["codeLineHeight", "2"],
])
  await page.locator("#reader-" + id).fill(value);
await page.getByRole("combobox", { name: "正文字体", exact: true }).click();
await page.getByRole("option", { name: "衬线阅读字体", exact: true }).click();
await page.getByRole("combobox", { name: "阅读主题", exact: true }).click();
await page.getByRole("option", { name: "深色阅读", exact: true }).click();
await page
  .getByRole("switch", { name: "代码长行自动换行", exact: true })
  .click();
assert.equal(
  await page
    .locator(".markdown-note")
    .evaluate((el) => getComputedStyle(el).fontSize),
  "24px",
);
assert.equal(
  await page
    .locator(".markdown-note p")
    .first()
    .evaluate((el) => getComputedStyle(el).lineHeight),
  "52.8px",
);
assert.equal(
  await page
    .locator(".reader-surface")
    .evaluate((el) => getComputedStyle(el).maxWidth),
  "760px",
);
assert.equal(
  await page.locator(".reader-surface").getAttribute("data-theme"),
  "night",
);
assert.equal(
  await page
    .locator(".note-code-block pre")
    .first()
    .evaluate((el) => getComputedStyle(el).whiteSpace),
  "pre-wrap",
);
assert.equal(
  await page
    .locator(".note-code-block pre")
    .first()
    .evaluate((el) => getComputedStyle(el).fontSize),
  "20px",
);
await page.screenshot({
  path: "test-results/reader-settings-desktop.png",
  fullPage: true,
});
await page.reload();
await page.locator(".markdown-note").waitFor();
assert.equal(
  await page
    .locator(".markdown-note")
    .evaluate((el) => getComputedStyle(el).fontSize),
  "24px",
);
assert.equal(
  await page.locator(".reader-surface").getAttribute("data-theme"),
  "night",
);
await page.getByRole("button", { name: "显示设置", exact: true }).click();
await page.setViewportSize({ width: 390, height: 844 });
assert.equal(
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  false,
);
await page.screenshot({
  path: "test-results/reader-settings-mobile.png",
  fullPage: true,
});
await page.getByRole("button", { name: "恢复默认", exact: true }).click();
await page.waitForFunction(
  () => document.querySelector("#reader-fontSize")?.value === "18",
);
assert.equal(await page.locator("#reader-fontSize").inputValue(), "18");
assert.equal(
  await page.locator(".reader-surface").getAttribute("data-theme"),
  "island",
);
await page.getByRole("button", { name: "收起显示设置", exact: true }).click();
await page.setViewportSize({ width: 1440, height: 1100 });
await page.getByRole("button", { name: "进入阅读模式", exact: true }).click();
assert.equal(await page.locator(".notes-directory").isVisible(), false);
assert.equal(await page.locator(".module-nav").isVisible(), false);
await page.getByRole("button", { name: "显示设置", exact: true }).click();
await page.locator("#reader-fontSize").fill("22");
assert.equal(
  await page
    .locator(".markdown-note")
    .evaluate((el) => getComputedStyle(el).fontSize),
  "22px",
);
await page.getByRole("button", { name: "恢复默认", exact: true }).click();
await page.getByRole("button", { name: "收起显示设置", exact: true }).click();

await page.screenshot({
  path: "test-results/notes-reading-desktop.png",
  fullPage: true,
});
await page.keyboard.press("Escape");
await page.getByRole("button", { name: "进入阅读模式", exact: true }).waitFor();
assert.equal(await page.locator(".notes-directory").isVisible(), true);
await page.setViewportSize({ width: 390, height: 844 });
await page.getByRole("button", { name: "进入阅读模式", exact: true }).click();
assert.equal(
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  false,
);
assert.equal(
  await page
    .locator(".note-code-block pre")
    .first()
    .evaluate((el) => getComputedStyle(el).whiteSpace),
  "pre",
);
assert.ok(
  await page
    .locator(".note-code-block pre")
    .first()
    .evaluate((el) => el.scrollWidth > el.clientWidth),
);
await page.screenshot({
  path: "test-results/notes-reading-mobile.png",
  fullPage: true,
});
await page.getByRole("button", { name: "退出阅读模式", exact: true }).click();
await page.setViewportSize({ width: 1440, height: 1100 });
await page.locator("#notes-search").fill("研究");
await page.locator(".note-excerpt").first().waitFor();
await page.locator("#notes-search").fill("无结果");
await page
  .getByText("没有找到匹配的笔记，换个关键词试试。", { exact: true })
  .waitFor();
await page.setViewportSize({ width: 390, height: 844 });
assert.equal(
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  false,
);
await page.setViewportSize({ width: 1440, height: 1100 });
await page.evaluate(() =>
  localStorage.setItem(
    "portal.reader.display.v1",
    JSON.stringify({
      fontSize: 999,
      width: -1,
      theme: "unexpected",
      font: "url(https://invalid)",
      wrapCode: "yes",
    }),
  ),
);
await page.reload();
await page.locator(".markdown-note").waitFor();
assert.equal(
  await page
    .locator(".markdown-note")
    .evaluate((el) => getComputedStyle(el).fontSize),
  "32px",
);
assert.equal(
  await page.locator(".reader-surface").getAttribute("data-theme"),
  "island",
);
await page.getByRole("button", { name: "显示设置", exact: true }).click();
await page.getByRole("button", { name: "恢复默认", exact: true }).click();
await page.getByRole("button", { name: "收起显示设置", exact: true }).click();
await page.route("**/portal-api/status", (r) =>
  r.fulfill({
    json: {
      time: new Date().toISOString(),
      services: [{ name: "Sub2API", ok: true, latencyMs: 3 }],
      load: ["0.1", "0.2", "0.3"],
      memory: { MemTotal: 1000000000, MemAvailable: 500000000 },
      uptimeSeconds: 86400,
      disk: { total: 40000000000, used: 10000000000, available: 30000000000 },
    },
  }),
);
await page.goto(base + "/status/");
await page.locator(".status-item").waitFor();
assert.equal(
  await page
    .locator(".page-status")
    .evaluate((el) => el.getBoundingClientRect().width),
  1440,
);
await page.route("**/portal-api/quota", (r) =>
  r.fulfill({
    json: {
      accounts: [
        {
          id: 1,
          name: "Test account",
          platform: "openai",
          status: "active",
          fiveHourRemaining: 75,
          sevenDayRemaining: 60,
        },
      ],
      generatedAt: new Date().toISOString(),
    },
  }),
);
await page.goto(base + "/quota/");
await page.locator(".quota-card").waitFor();
assert.equal(
  await page
    .locator(".page-quota")
    .evaluate((el) => el.getBoundingClientRect().width),
  1440,
);
assert.match(await page.locator(".quota-card").innerText(), /75.0%/);
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(base);
await page.locator(".cards").waitFor();
assert.equal(
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
  false,
);
await page.screenshot({ path: "test-results/home-mobile.png", fullPage: true });
// Logout posts asynchronously and then navigates home. Wait for both before
// starting another navigation; otherwise that navigation cancels the POST or
// races the application's own redirect.
const logoutResponse = page.waitForResponse(
  (r) =>
    r.url() === base + "/portal-api/logout" && r.request().method() === "POST",
);
const logoutNavigation = page.waitForNavigation({
  url: base + "/",
  waitUntil: "domcontentloaded",
});
await page.locator("#account").click();
assert.equal((await logoutResponse).status(), 200);
await logoutNavigation;
assert.equal(
  (await (await context.request.get(base + "/portal-api/session")).json())
    .authenticated,
  false,
);
await page.goto(base + "/quota/");
await page.locator("#password").waitFor();
assert.deepEqual(errors, []);
console.log(
  "PASS: home, mobile, tools, login/logout, chat persistence, prompts, notes search/read/XSS, retired routes, status, quota, XSS text escaping",
);
await browser.close();
