import { chromium, webkit, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({
    headless: true,
    ...(engine === chromium
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined }
      : {}),
  });
  try {
    const context = await browser.newContext({
      ...devices["iPhone 13"],
      serviceWorkers: "block",
      colorScheme: "dark",
    });
    const page = await context.newPage();
    let release;
    const hold = new Promise((resolve) => (release = resolve));
    await page.route("**/portal-assets/access.js", async (route) => {
      await hold;
      await route.continue();
    });
    await page.goto(base, { waitUntil: "commit" });
    await page.locator(".startup-placeholder").waitFor();
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Codex|Obsidian|量化/,
    );
    release();
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    const requests = [];
    page.on("request", (r) => requests.push(r.url()));
    await page.locator("#login-form button").click();
    await page.locator(".island-header").waitFor();
    assert(
      !requests.some((u) => /\/(security-|notes-|chat-markdown-)/.test(u)),
      "home eagerly downloaded route modules",
    );
    await page.route("**/portal-api/session", (route) => route.abort());
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await page.getByText("网络暂时不可用，请检查连接后重试。").waitFor();
    assert.equal(await page.locator(".island-header").isVisible(), false);
    assert.equal(
      await page
        .locator("html")
        .evaluate((el) => getComputedStyle(el).visibility),
      "visible",
    );
    await page.unroute("**/portal-api/session");
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.locator(".island-header").waitFor();
    // A slow connection must time out visibly, with concurrent lifecycle events deduplicated.
    let probes = 0;
    await page.route("**/portal-api/session", async (route) => {
      probes++;
      await new Promise((resolve) => setTimeout(resolve, 9000));
      await route.abort().catch(() => {});
    });
    await page.evaluate(() => {
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      );
      window.dispatchEvent(new Event("online"));
    });
    await page
      .getByText("网络暂时不可用，请检查连接后重试。")
      .waitFor({ timeout: 12000 });
    assert.equal(probes, 1, "resume checks were not deduplicated");
    await page.unroute("**/portal-api/session");
    await context.request.post(base + "/portal-api/logout", {
      data: {},
      headers: { Origin: base },
    });
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.locator("#password").waitFor();
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Codex|Obsidian|量化/,
    );
    console.log(
      engine.name() +
        " startup, lazy routes, resume recovery and privacy passed",
    );
  } finally {
    await browser.close();
  }
}
