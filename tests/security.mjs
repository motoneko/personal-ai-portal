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
  const queries = [];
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
    queries.push(new URL(route.request().url()).searchParams);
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
        snapshot: 101,
        range: { from: now - 3600, to: now },
        breakdowns: {
          bucketSeconds: 3600,
          timeline: [{ at: now - 3600, total: 1, failed: 1, suspected: 0 }],
          route: [{ key: "/notes/", count: 1 }],
          kind: [{ key: "login_failed", count: 1 }],
          status: [{ key: "401", count: 1 }],
        },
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
  await p.getByRole("button", { name: "高级筛选", exact: true }).click();
  await p.getByRole("textbox", { name: "访问入口筛选" }).fill("/notes/");
  await p.getByRole("combobox", { name: "HTTP 方法", exact: true }).click();
  await p.getByRole("option", { name: "GET", exact: true }).click();
  await p.getByRole("combobox", { name: "HTTP 状态类别" }).click();
  await p.getByRole("option", { name: "4xx", exact: true }).click();
  const filtered = p.waitForResponse(
    (r) =>
      r.url().includes("/portal-api/security?") &&
      new URL(r.url()).searchParams.get("status") === "4xx",
  );
  await p.getByRole("button", { name: "应用筛选", exact: true }).click();
  await filtered;
  const latest = queries.at(-1);
  assert.equal(latest.get("route"), "/notes/");
  assert.equal(latest.get("method"), "GET");
  await p
    .getByLabel("当前筛选条件")
    .getByText("状态 · 4xx", { exact: true })
    .waitFor();
  await p.getByRole("button", { name: "查看详情", exact: true }).click();
  await p
    .getByRole("region", { name: "事件详情" })
    .getByText("事件 #101", { exact: true })
    .waitFor();
  assert.equal(await p.evaluate(() => window.securityXSS), undefined);
  await p.getByText("查看每个时段的数据", { exact: true }).click();
  await p
    .getByRole("columnheader", { name: "时段开始", exact: true })
    .waitFor();
  const reset = p.waitForResponse(
    (r) =>
      r.url().includes("/portal-api/security?") &&
      !new URL(r.url()).searchParams.has("status"),
  );
  await p.getByRole("button", { name: "重置筛选", exact: true }).click();
  await reset;
  assert(!queries.at(-1).has("method"));
  assert(!queries.at(-1).has("route"));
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
