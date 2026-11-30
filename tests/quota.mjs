import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
try {
  const c = await browser.newContext({
    viewport: { width: 1440, height: 1100 },
  });
  const p = await c.newPage();
  p.setDefaultTimeout(15000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base + "/quota/");
  await p
    .getByLabel("空间密码")
    .fill("preview-only-password-not-for-production");
  const login = p.waitForResponse(
    (r) => r.url().endsWith("/portal-api/login") && r.status() === 200,
  );
  await p.getByRole("button", { name: "解锁小岛", exact: true }).click();
  await login;
  let count = 0,
    credits = 3,
    calls = 0,
    rejected = false,
    uncertain = false;
  const overview = () => ({
    resetConfigured: true,
    generatedAt: new Date().toISOString(),
    accounts: [
      {
        id: 1,
        name: "Reset test",
        platform: "openai",
        status: "active",
        fiveHourRemaining: 20,
        sevenDayRemaining: 30,
        resetCount: count,
      },
    ],
  });
  const detail = () => ({
    availableResets: credits,
    resetCount: count,
    resetState: uncertain ? "uncertain" : "",
    fiveHourRemaining: count ? 100 : 20,
    fetchedAt: Math.floor(Date.now() / 1000),
  });
  await p.route("**/portal-api/quota", (r) => r.fulfill({ json: overview() }));
  await p.route("**/portal-api/quota/1", (r) => r.fulfill({ json: detail() }));
  await p.route("**/portal-api/quota/1/reset", async (r) => {
    calls++;
    assert.match(r.request().postDataJSON().requestId, /^[a-z0-9-]{36}$/);
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (rejected)
      return r.fulfill({
        status: 502,
        json: { error: "上游拒绝重置（测试）" },
      });
    count++;
    credits--;
    return r.fulfill({
      json: { ...detail(), status: "succeeded", windowsReset: 2 },
    });
  });
  await p.goto(base + "/quota/");
  await p
    .locator(".quota-reset-available strong")
    .getByText("3 次", { exact: true })
    .waitFor();
  assert.equal(
    await p.locator(".quota-reset-count strong").innerText(),
    "0 次",
  );
  await p.getByRole("button", { name: "Reset 额度", exact: true }).click();
  await p.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal(calls, 0, "cancel must not consume a credit");
  await p.getByRole("button", { name: "Reset 额度", exact: true }).click();
  const confirm = p.getByRole("button", {
    name: "确认消耗 1 次并重置",
    exact: true,
  });
  // Two events in the same frame must still send one request.
  await confirm.evaluate((button) => {
    button.click();
    button.click();
  });
  await p
    .locator(".quota-reset-count strong")
    .getByText("1 次", { exact: true })
    .waitFor();
  await p
    .locator(".quota-reset-available strong")
    .getByText("2 次", { exact: true })
    .waitFor();
  assert.equal(calls, 1);
  assert.match(await p.locator(".quota-card").innerText(), /100.0%/);
  await p.reload();
  await p
    .locator(".quota-reset-count strong")
    .getByText("1 次", { exact: true })
    .waitFor();
  rejected = true;
  await p.getByRole("button", { name: "Reset 额度", exact: true }).click();
  await p
    .getByRole("button", { name: "确认消耗 1 次并重置", exact: true })
    .click();
  await p.getByText("上游拒绝重置（测试）", { exact: true }).waitFor();
  assert.equal(
    await p.locator(".quota-reset-count strong").innerText(),
    "1 次",
  );
  assert.equal(credits, 2);
  fs.mkdirSync("test-results", { recursive: true });
  await p.screenshot({
    path: "test-results/quota-reset-desktop.png",
    animations: "disabled",
    fullPage: true,
  });
  credits = 0;
  await p.reload();
  await p
    .locator(".quota-reset-available strong")
    .getByText("0 次", { exact: true })
    .waitFor();
  assert.equal(
    await p
      .getByRole("button", { name: "Reset 额度", exact: true })
      .isDisabled(),
    true,
  );
  credits = 1;
  uncertain = true;
  await p.reload();
  await p.getByText(/上次结果待确认/).waitFor();
  assert.equal(
    await p
      .getByRole("button", { name: "Reset 额度", exact: true })
      .isDisabled(),
    true,
  );
  uncertain = false;
  await p.reload();
  await p
    .locator(".quota-reset-available strong")
    .getByText("1 次", { exact: true })
    .waitFor();
  await p.setViewportSize({ width: 390, height: 844 });
  await p.getByRole("button", { name: "Reset 额度", exact: true }).click();
  await p
    .getByRole("button", { name: "确认消耗 1 次并重置", exact: true })
    .waitFor();
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  await p.screenshot({
    path: "test-results/quota-reset-mobile.png",
    fullPage: false,
    animations: "disabled",
  });
  await p.getByRole("button", { name: "取消", exact: true }).click();
  await p.getByRole("button", { name: "退出登录", exact: true }).click();
  await p.getByRole("button", { name: "解锁小岛", exact: true }).waitFor();
  await p.goto(base + "/quota/");
  await p.getByLabel("空间密码").waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "PASS quota reset: confirmation/cancel, duplicate-click protection, live remaining/count updates, persisted count reload, rejection/zero/uncertain states, mobile and login protection",
  );
} finally {
  await browser.close();
}
