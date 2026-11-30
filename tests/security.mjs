import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const b = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
try {
  const c = await b.newContext({ viewport: { width: 1440, height: 1100 } }),
    p = await c.newPage();
  p.setDefaultTimeout(15000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  assert.equal(
    (await c.request.get(base + "/portal-api/security")).status(),
    401,
  );
  await p.goto(base + "/security/");
  await p
    .getByLabel("空间密码")
    .fill("preview-only-password-not-for-production");
  const loggedIn = p.waitForResponse(
    (r) => r.url().endsWith("/portal-api/login") && r.status() === 200,
  );
  await p.getByRole("button", { name: "解锁小岛", exact: true }).click();
  await loggedIn;
  await p.getByRole("heading", { name: "访问与安全", exact: true }).waitFor();
  await p.locator(".security-map .leaflet-overlay-pane path").first().waitFor();
  const now = Math.floor(Date.now() / 1000);
  const row = {
    id: 101,
    at: now,
    kind: "login_failed",
    ip: "203.0.113.8",
    route: "/notes/",
    method: "GET",
    status: 401,
    location: {
      country: "测试国家",
      city: '<img src=x onerror="window.securityXSS=1">',
      lat: 1.35,
      lon: 103.8,
    },
  };
  await p.route("**/portal-api/security?**", async (route) => {
    await route.fulfill({
      json: {
        summary: { total: 1, ips: 1, visits: 0, failed: 1, suspected: 0 },
        records: [row],
        points: [
          {
            ip: row.ip,
            count: 1,
            failed: 1,
            suspicious: 0,
            location: row.location,
          },
        ],
        located: 1,
        next: 0,
        bans: [],
        meta: { startedAt: now, collectorAt: now },
        geoReady: true,
      },
    });
  });
  await p.getByRole("button", { name: "刷新记录", exact: true }).click();
  await p
    .locator(".security-table")
    .getByText("203.0.113.8", { exact: true })
    .waitFor();
  assert.equal(await p.evaluate(() => window.securityXSS), undefined);
  await p.locator(".security-map .leaflet-interactive").last().click();
  assert.equal(
    await p.getByRole("textbox", { name: "来源 IP 筛选" }).inputValue(),
    "203.0.113.8",
  );
  await p.getByRole("button", { name: "清除 IP" }).click();
  fs.mkdirSync("test-results", { recursive: true });
  await p.screenshot({
    path: "test-results/security-desktop.png",
    fullPage: true,
  });
  await p.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await p.screenshot({
    path: "test-results/security-mobile.png",
    fullPage: true,
  });
  await p.unroute("**/portal-api/security?**");
  await p.evaluate(() =>
    fetch("/portal-api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(
    (await c.request.get(base + "/portal-api/security")).status(),
    401,
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS security page: login protection, local world map, source IP filtering, XSS safety, mobile layout, logout",
  );
} finally {
  await b.close();
}
