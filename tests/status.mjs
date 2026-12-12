import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
assert.equal(
  new URL(base).hostname,
  "127.0.0.1",
  "status fixtures are local-only",
);
await mkdir("test-results", { recursive: true });
for (const [name, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  const browser = await engine.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  let requests = 0,
    failure = false,
    missingMemory = false;
  try {
    assert.equal(
      (await context.request.get(base + "/portal-api/status")).status(),
      401,
    );
    await page.goto(base + "/status/");
    assert.equal(await page.locator(".status-item").count(), 0);
    await page.route("**/portal-api/status", (route) => {
      requests++;
      return failure
        ? route.fulfill({ status: 503, json: { error: "fixture offline" } })
        : route.fulfill({
            json: {
              time: new Date().toISOString(),
              cpuCount: 2,
              load: ["0.2", "0.3", "0.4"],
              uptimeSeconds: 3661,
              memory: missingMemory
                ? {}
                : {
                    MemTotal: 2000000000,
                    MemAvailable: 1000000000,
                    SwapTotal: 1000000000,
                    SwapFree: 900000000,
                  },
              disk: {
                total: 60000000000,
                used: 26000000000,
                available: 32000000000,
              },
              services: [
                "Sub2API",
                "额度服务",
                "Codex / agy 遥控服务",
                "Claude 执行器",
                "协作房间",
                "量化工作台",
                "笔记语音服务",
              ].map((name) => ({ name, ok: true, latencyMs: 2 })),
            },
          });
    });
    await page.route("**/portal-api/status/network", (route) =>
      route.fulfill({
        json: {
          state: "ready",
          current: {
            time: new Date().toISOString(),
            downloadBps: 1000000,
            uploadBps: 2000000,
          },
          history: [],
          interfaces: ["ens5"],
          limits: { downloadMbps: 5000, uploadMbps: 5000 },
          limitSource: "profile",
          profile: {
            name: "AWS t3.small",
            baselineMbps: 128,
            burstMbps: 5000,
            url: "https://docs.aws.amazon.com/ec2/latest/instancetypes/gp.html#gp_network",
          },
        },
      }),
    );
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.locator(".status-item").first().waitFor();
    assert.equal(await page.locator(".status-item").count(), 7);
    const content = await page.locator(".page-status").innerText();
    for (const text of [
      "0 天 1 小时 1 分",
      "Swap",
      "2 个逻辑 CPU",
      "AWS t3.small",
      "128 Mbps",
      "非主动测速",
    ])
      assert.ok(content.includes(text), text);
    const resourceBox = await page.locator(".stats-grid").boundingBox();
    const networkBox = await page.locator(".bandwidth-section").boundingBox();
    assert.ok(
      resourceBox.y < networkBox.y,
      "resource overview precedes network chart",
    );
    await page.screenshot({
      path: `test-results/status-${name}-desktop.png`,
      fullPage: true,
    });
    await page.clock.install();
    // Manual refresh installs the poll timer after the clock is installed.
    await page.locator("#refresh").click();
    await page.waitForTimeout(150);
    const before = requests;
    await page.clock.fastForward(31000);
    await page.waitForTimeout(150);
    assert.ok(requests > before, "status automatically refreshes");
    await page.evaluate(() => {
      window.statusTestHidden = true;
      Object.defineProperty(document, "hidden", {
        configurable: true,
        get: () => window.statusTestHidden,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(100);
    const hidden = requests;
    await page.clock.fastForward(61000);
    await page.waitForTimeout(100);
    assert.equal(requests, hidden, "hidden page does not poll services");
    failure = true;
    await page.evaluate(() => {
      window.statusTestHidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page
      .getByText("状态更新失败，显示的是上次数据；正在重试。", { exact: true })
      .waitFor();
    assert.ok(
      (await page.locator(".status-item").first().innerText()).includes(
        "待更新",
      ),
    );
    failure = false;
    missingMemory = true;
    await page.locator("#refresh").click();
    await page.getByText("等待主机内存指标", { exact: true }).waitFor();
    assert.ok(!(await page.locator(".stats-grid").innerText()).includes("NaN"));
    assert.ok(
      (await page.locator(".status-item").first().innerText()).includes("在线"),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      "mobile has no horizontal overflow",
    );
    await page.screenshot({
      path: `test-results/status-${name}-mobile.png`,
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${name}: status resources, service coverage, automatic/hidden polling, stale recovery, missing metrics and mobile layout`,
    );
  } finally {
    await context.close();
    await browser.close();
  }
}
