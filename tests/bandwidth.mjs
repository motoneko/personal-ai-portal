import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const root = resolve(
  process.env.PORTAL_TEST_PROC || "/tmp/portal-bandwidth-test-proc",
);
assert.ok(
  root.startsWith("/tmp/portal-bandwidth-"),
  "use a dedicated temporary proc fixture",
);
assert.ok(
  new URL(base).hostname === "127.0.0.1",
  "synthetic counter fixture is local-only",
);
const net = join(root, "1/net");
await mkdir(net, { recursive: true });
await mkdir(join(root, "net"), { recursive: true });
await writeFile(
  join(net, "route"),
  "Iface Destination Gateway Flags RefCnt Use Metric Mask\nens5 00000000 0100000A 0003 0 0 100 00000000\n",
);
// A misleading /proc/net would measure the container instead of host PID 1.
await writeFile(
  join(root, "net/dev"),
  "eth0: 999999999 0 0 0 0 0 0 0 999999999 0 0 0 0 0 0 0\n",
);
let rx = 1000000,
  tx = 2000000,
  stopped = false,
  pausedCounters = false,
  timer;
let writing = Promise.resolve();
async function counters() {
  if (!pausedCounters) {
    rx += 2500000;
    tx += 1250000;
    await writeFile(
      join(net, "dev.next"),
      `ens5: ${rx} 0 0 0 0 0 0 0 ${tx} 0 0 0 0 0 0 0\nlo: 999999999 0 0 0 0 0 0 0 999999999 0 0 0 0 0 0 0\n`,
    );
    await rename(join(net, "dev.next"), join(net, "dev"));
  }
  if (!stopped)
    timer = setTimeout(() => {
      writing = counters();
    }, 1000);
}
writing = counters();
await writing;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1100 },
});
const page = await context.newPage(),
  errors = [];
page.on("pageerror", (e) => errors.push(e.message));
let requests = 0;
page.on("request", (r) => {
  if (r.url().endsWith("/status/network") && r.method() === "GET") requests++;
});
async function api(method = "GET", data) {
  return context.request.fetch(base + "/portal-api/status/network", {
    method,
    data,
    headers: { Origin: base, "Content-Type": "application/json" },
  });
}
try {
  assert.equal((await api()).status(), 401);
  await page.goto(base + "/status/");
  assert.equal(await page.locator(".bandwidth-section").count(), 0);
  await page
    .locator("#password")
    .fill("preview-only-password-not-for-production");
  await page.locator("#login-form button").click();
  await page.getByText("实时采集中", { exact: true }).waitFor();
  const panel = page.locator(".bandwidth-section");
  assert.match(await panel.innerText(), /ens5/);
  assert.match(await panel.innerText(), /AWS t3.micro/);
  assert.match(await panel.innerText(), /64 Mbps/);
  assert.match(await panel.innerText(), /5 Gbps/);
  assert.ok(
    await panel
      .locator('svg[role="img"] polyline')
      .first()
      .getAttribute("points"),
  );
  await page.getByRole("button", { name: "设置带宽上限", exact: true }).click();
  await page
    .getByRole("spinbutton", { name: "下行上限（Mbps）", exact: true })
    .fill("200");
  await page
    .getByRole("spinbutton", { name: "上行上限（Mbps）", exact: true })
    .fill("100");
  await page.getByRole("button", { name: "保存上限", exact: true }).click();
  await page.locator(".bandwidth-settings").waitFor({ state: "hidden" });
  assert.match(
    await panel
      .locator('[data-direction="download"] .bandwidth-capacity')
      .innerText(),
    /200 Mbps/,
  );
  assert.match(
    await panel
      .locator('[data-direction="upload"] .bandwidth-capacity')
      .innerText(),
    /100 Mbps/,
  );
  const measurements = await panel
    .locator(".bandwidth-direction")
    .evaluateAll((nodes) =>
      nodes.map((node) => ({
        mbps: Number(
          node
            .querySelector(".bandwidth-rate strong")
            .textContent.replaceAll(",", ""),
        ),
        percent: Number(
          node
            .querySelector(".bandwidth-usage strong")
            .textContent.replace("%", ""),
        ),
      })),
    );
  for (const [index, value] of measurements.entries()) {
    assert.ok(
      value.mbps > 0 && value.mbps < 50,
      "sample actual deltas, not cumulative/container counters",
    );
    assert.ok(
      Math.abs(value.percent - (value.mbps / [200, 100][index]) * 100) < 0.02,
      "Mbps occupancy uses bits, not bytes",
    );
  }
  await page.reload();
  await page.getByText("实时采集中", { exact: true }).waitFor();
  assert.equal((await (await api()).json()).limits.downloadMbps, 200);
  await page.getByRole("button", { name: "设置带宽上限", exact: true }).click();
  const input = page.getByRole("spinbutton", {
    name: "下行上限（Mbps）",
    exact: true,
  });
  await input.fill("1234");
  await page.waitForTimeout(2400);
  assert.equal(
    await input.inputValue(),
    "1234",
    "polling must not overwrite an edit",
  );
  await page.getByRole("button", { name: "取消", exact: true }).click();
  pausedCounters = true;
  await writing;
  await rename(join(net, "dev"), join(net, "dev.offline"));
  await page.getByText("暂未采集", { exact: true }).waitFor();
  assert.deepEqual(
    await panel.locator(".bandwidth-rate strong").allTextContents(),
    ["—", "—"],
  );
  await rename(join(net, "dev.offline"), join(net, "dev"));
  pausedCounters = false;
  await page.getByText("实时采集中", { exact: true }).waitFor();
  await page.route("**/portal-api/status/network", (route) =>
    route.fulfill({ status: 503, json: { error: "temporarily unavailable" } }),
  );
  await page.getByText("连接中断", { exact: true }).waitFor();
  assert.deepEqual(
    await panel.locator(".bandwidth-rate strong").allTextContents(),
    ["—", "—"],
    "stale data must not claim to be live",
  );
  await page.unroute("**/portal-api/status/network");
  await page.getByText("实时采集中", { exact: true }).waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const before = requests;
  await page.waitForTimeout(2600);
  assert.equal(requests, before, "background page stops polling");
  const resumed = page.waitForResponse(
    (r) =>
      r.url().endsWith("/status/network") && r.request().method() === "GET",
  );
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await resumed;
  assert.equal(
    (await api("PUT", { downloadMbps: 0, uploadMbps: 0 })).status(),
    200,
  );
  await page.waitForFunction(() =>
    [...document.querySelectorAll(".bandwidth-capacity strong")].every(
      (el) => el.textContent === "未设置",
    ),
  );
  assert.deepEqual(
    await panel.locator(".bandwidth-usage strong").allTextContents(),
    ["—", "—"],
  );
  await page.getByRole("button", { name: "设置带宽上限", exact: true }).click();
  await page.getByRole("button", { name: "恢复实例规格", exact: true }).click();
  await page.locator(".bandwidth-settings").waitFor({ state: "hidden" });
  assert.equal((await (await api()).json()).limitSource, "profile");
  await mkdir("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/bandwidth-desktop.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  await page.screenshot({
    path: "test-results/bandwidth-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  console.log(
    "PASS bandwidth: host counters, Mbps/occupancy, profile baseline/burst, settings persistence, sampling outage/recovery, stale connection, background polling, mobile and anonymous privacy",
  );
} finally {
  stopped = true;
  clearTimeout(timer);
  await writing;
  await api("DELETE", {}).catch(() => {});
  await context.request
    .post(base + "/portal-api/logout", { data: {}, headers: { Origin: base } })
    .catch(() => {});
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
