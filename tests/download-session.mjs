import { chromium, webkit, devices } from "playwright";
import assert from "node:assert/strict";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
      ...devices["iPhone 13"],
      acceptDownloads: true,
      serviceWorkers: "block",
    });
    assert.equal(
      (
        await context.request.post(base + "/portal-api/login", {
          headers: { Origin: base },
          data: { password: "preview-only-password-not-for-production" },
        })
      ).status(),
      200,
    );
    const page = await context.newPage();
    page.on("pageerror", (e) => console.error(e.message));
    page.on("console", (m) => {
      if (m.type() === "error") console.error(m.text());
    });
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      let hidden = false;
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => hidden,
      });
      window.setTestVisibility = (value) => {
        hidden = value;
        document.dispatchEvent(new Event("visibilitychange"));
      };
      window.sessionMode = "normal";
      window.sessionCalls = 0;
      window.fetch = async (input, opts) => {
        if (String(input) !== "/portal-api/session")
          return original(input, opts);
        window.sessionCalls++;
        if (window.sessionMode === "abort-once") {
          window.sessionMode = "normal";
          throw new TypeError("download cancelled fetch");
        }
        if (window.sessionMode === "offline")
          throw new TypeError("Failed to fetch");
        if (window.sessionMode === "suspend") {
          window.sessionMode = "normal";
          return new Promise((resolve, reject) => {
            window.rejectOldSession = () =>
              reject(new TypeError("suspended page"));
            opts.signal.addEventListener(
              "abort",
              () => reject(new DOMException("Aborted", "AbortError")),
              { once: true },
            );
          });
        }
        return original(input, opts);
      };
    });
    await page.route("**/codex/", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script src="/portal-assets/session-guard.js"></script><script defer src="/codex/assets/installer-fixture.js"></script></head><body><main id="installer"><h1>连接新电脑</h1><button id="download">下载并绑定这台电脑</button><p id="ready"></p></main></body></html>`,
      }),
    );
    await page.route("**/codex/assets/installer-fixture.js", (r) =>
      r.fulfill({
        contentType: "text/javascript",
        body: `document.querySelector('#download').onclick=async()=>{const r=await fetch('/codex/api/install/download',{method:'POST'});const url=URL.createObjectURL(await r.blob());const a=document.createElement('a');a.href=url;a.download='qizhan-linux-amd64-setup.zip';document.body.append(a);a.click();a.remove();document.querySelector('#ready').textContent='ZIP 安装包已准备好';setTimeout(()=>window.dispatchEvent(new Event('online')),100);};`,
      }),
    );
    const zip = Buffer.from(
      "504b05060000000000000000000000000000000000000000",
      "hex",
    );
    await page.route("**/codex/api/install/download", (r) =>
      r.fulfill({ contentType: "application/zip", body: zip }),
    );
    await page.goto(base + "/codex/");
    await page.evaluate(() => {
      window.sessionMode = "abort-once";
    });
    const downloading = page.waitForEvent("download").catch((e) => {
      throw e;
    });
    await page.getByRole("button", { name: "下载并绑定这台电脑" }).click();
    const downloaded = await downloading;
    assert.equal(
      downloaded.suggestedFilename(),
      "qizhan-linux-amd64-setup.zip",
    );
    assert.equal(await downloaded.failure(), null);
    // Saving the file is not sufficient: the installation instructions must stay usable.
    await page.waitForFunction(
      () =>
        !document.documentElement.hasAttribute("data-session-pending") &&
        window.sessionCalls === 2,
      {},
      { timeout: 4000 },
    );
    assert.equal(
      await page.locator("#ready").innerText(),
      "ZIP 安装包已准备好",
    );
    assert.equal(await page.locator("#installer").isVisible(), true);
    await page.evaluate(() => {
      window.sessionMode = "suspend";
      window.dispatchEvent(new Event("online"));
    });
    await page.waitForFunction(() => !!window.rejectOldSession);
    await page.evaluate(() => window.setTestVisibility(true));
    assert.equal(await page.locator("#installer").isVisible(), false);
    await page.evaluate(() => window.setTestVisibility(false));
    await page.waitForFunction(
      () => !document.documentElement.hasAttribute("data-session-pending"),
      {},
      { timeout: 4000 },
    );
    await page.evaluate(() => window.rejectOldSession());
    assert.equal(
      await page.locator("#installer").isVisible(),
      true,
      "late rejection must not re-cover the resumed page",
    );
    // Some download/navigation returns produce a non-persisted pageshow.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide"));
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: false }),
      );
    });
    await page.waitForFunction(
      () => !document.documentElement.hasAttribute("data-session-pending"),
      {},
      { timeout: 4000 },
    );
    await page.evaluate(() => {
      window.sessionCalls = 0;
      window.sessionMode = "offline";
      window.dispatchEvent(new Event("online"));
    });
    await page.getByText("网络暂时不可用，请检查连接后重试。").waitFor();
    assert.equal(
      await page.evaluate(() => window.sessionCalls),
      2,
      "retry must be bounded",
    );
    assert.equal(await page.locator("#installer").isVisible(), false);
    await page.evaluate(() => (window.sessionMode = "normal"));
    await page.getByRole("button", { name: "重试", exact: true }).click();
    await page.waitForFunction(
      () => !document.documentElement.hasAttribute("data-session-pending"),
    );
    await context.request.post(base + "/portal-api/logout", {
      headers: { Origin: base },
      data: {},
    });
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.locator("#password").waitFor();
    assert.equal(await page.locator("#installer").count(), 0);
    console.log(
      `PASS ${engine.name()}: ZIP save and usable instructions, cancelled request recovery, resume generations, offline fail-closed and logout`,
    );
  } finally {
    await browser.close();
  }
}
