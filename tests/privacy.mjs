import { chromium } from "playwright";
import assert from "node:assert/strict";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
try {
  const context = await browser.newContext(),
    page = await context.newPage();
  const privateWords =
    /栖站书架|阿衰|FMHY|agy|AI 翻译|Codex|Obsidian|量化|Drawnix|协作白板|额度|AI 聊天|服务状态|访问与安全|工具箱/;
  for (const path of [
    "/",
    "/codex/",
    "/agy/",
    "/quant/",
    "/notes/",
    "/fmhy/",
    "/ashuai/",
    "/books/",
    "/tools/",
    "/draw/editor",
    "/draw/workspace",
    "/quota/",
    "/status/",
    "/security/",
    "/ios/",
  ]) {
    await page.goto(base + path);
    await page.locator("#password").waitFor();
    assert.equal(await page.locator(".module-nav, .topbar, .cards").count(), 0);
    assert.doesNotMatch(await page.title(), privateWords);
    assert.doesNotMatch(await page.locator("body").innerText(), privateWords);
  }
  for (const path of [
    "/portal-assets/app.js",
    "/portal-assets/app.css",
    "/portal-assets/workspace-theme.css",
    "/portal-assets/drawing.js",
    "/board-assets/board.js",
    "/codex/assets/app.js",
    "/portal-api/navigation",
    "/portal-api/models",
    "/portal-api/notes",
    "/portal-api/fmhy",
    "/portal-api/ashuai/state",
    "/portal-api/ashuai/volumes",
    "/portal-api/books",
    "/portal-assets/book-pdf.js",
    "/portal-api/status/network",
  ]) {
    const response = await context.request.get(base + path);
    assert.equal(response.status(), 401, path);
    assert.doesNotMatch(await response.text(), privateWords);
  }
  assert.deepEqual(
    await (await context.request.get(base + "/portal-api/session")).json(),
    { authenticated: false },
  );
  for (const path of [
    "/portal-assets/access.js",
    "/portal-assets/theme.js",
    "/portal-assets/theme.css",
    "/portal-assets/manifest.webmanifest",
    "/portal-sw.js",
  ]) {
    const response = await context.request.get(base + path);
    assert.equal(response.status(), 200);
    assert.doesNotMatch(await response.text(), privateWords, path);
  }
  await page.goto(base + "/tools/");
  await page
    .locator("#password")
    .fill(
      process.env.PORTAL_TEST_PASSWORD ||
        "preview-only-password-not-for-production",
    );
  await page.locator("#login-form button").click();
  await page.locator("#json-input").waitFor();
  assert.equal(new URL(page.url()).pathname, "/tools/");
  const second = await context.newPage();
  await second.goto(base + "/quota/");
  await second.locator(".module-nav").waitFor();
  await page.getByRole("button", { name: "退出登录", exact: true }).click();
  await page.locator("#password").waitFor();
  await second.locator("#password").waitFor();
  assert.equal(
    await second.locator(".module-nav").count(),
    0,
    "logout must clear other tabs",
  );
  await page.goBack();
  await page.locator("#password").waitFor();
  assert.equal(
    await page.locator(".module-nav").count(),
    0,
    "browser back must not expose modules",
  );
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  console.log(
    "PASS anonymous HTML, titles, bundles, APIs, generic PWA, direct-route login, logout across tabs/back, mobile",
  );
} finally {
  await browser.close();
}
