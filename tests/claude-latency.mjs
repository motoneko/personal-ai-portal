import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.BENCH_URL,
  label = process.env.BENCH_LABEL;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
for (const rtt of [0, 100, 200]) {
  const browser = await chromium.launch({ headless: true });
  const timers = new Set();
  const delay = (fn) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      try {
        fn();
      } catch {}
    }, rtt / 2);
    timers.add(timer);
  };
  try {
    const context = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
        serviceWorkers: "block",
      }),
      page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.routeWebSocket(
      "**/portal-api/claude/terminals/*/socket*",
      (ws) => {
        const server = ws.connectToServer();
        ws.onMessage((m) => delay(() => server.send(m)));
        server.onMessage((m) => delay(() => ws.send(m)));
      },
    );
    await page.route("**/portal-api/claude/terminals/**", async (route) => {
      if (!/\/(input|output)(\?|$)/.test(route.request().url()))
        return route.continue();
      await wait(rtt / 2);
      const response = await route.fetch();
      await wait(rtt / 2);
      await route.fulfill({ response });
    });
    await page.goto(base + "/claude/");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.getByText("已登录 Claude 官方账号", { exact: true }).waitFor();
    await page.getByLabel("新项目名称").fill("Bench " + label + " " + rtt);
    await page.getByRole("button", { name: "新建项目", exact: true }).click();
    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await page.locator(".xterm-helper-textarea").focus();
    async function prepare(marker) {
      await page.evaluate((marker) => {
        window.benchDone = null;
        const screen = document.querySelector(".xterm-screen");
        let start;
        const handler = () => {
          start ??= performance.now();
        };
        document.addEventListener("keydown", handler, true);
        const observer = new MutationObserver(() => {
          if (start !== undefined && screen.textContent.includes(marker)) {
            window.benchDone = performance.now() - start;
            observer.disconnect();
            document.removeEventListener("keydown", handler, true);
          }
        });
        observer.observe(screen, {
          subtree: true,
          childList: true,
          characterData: true,
        });
      }, marker);
    }
    const samples = [];
    for (let i = 0; i < 20; i++) {
      // Each sample appends one unique ASCII character. The growing suffix is
      // unambiguous; a newline is not sent, so no model task can be submitted.
      const char = String.fromCharCode(65 + i);
      const marker = Array.from({ length: i + 1 }, (_, j) =>
        String.fromCharCode(65 + j),
      ).join("");
      await prepare(marker);
      await page.keyboard.press(char);
      await page.waitForFunction(() => window.benchDone !== null);
      samples.push(await page.evaluate(() => window.benchDone));
      await wait(20 + ((i * 37) % 160));
    }
    const burst = "uvwxy1234567890klmno";
    await prepare(burst);
    await page.keyboard.type(burst, { delay: 5 });
    await page.waitForFunction(() => window.benchDone !== null);
    const burstMs = await page.evaluate(() => window.benchDone);
    page.on("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "结束终端", exact: true }).click();
    await page.getByText("终端已结束 · 会话可重新打开").waitFor();
    const sorted = samples.slice().sort((a, b) => a - b),
      round = (n) => Math.round(n);
    const row = {
      label,
      rtt,
      samples: 20,
      p50: round(sorted[9]),
      p95: round(sorted[18]),
      max: round(sorted[19]),
      burst20Ms: round(burstMs),
      errors,
    };
    results.push(row);
    console.log(JSON.stringify(row));
    assert.deepEqual(errors, []);
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await browser.close();
  }
}
if (process.env.BENCH_RESULTS)
  fs.writeFileSync(process.env.BENCH_RESULTS, JSON.stringify(results, null, 2));
