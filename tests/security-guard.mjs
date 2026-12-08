import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport: { width: 1280, height: 1000 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await context.request.post(base + "/portal-api/login", {
      headers: { Origin: base },
      data: { password: "preview-only-password-not-for-production" },
    });
    const now = Math.floor(Date.now() / 1000);
    let reviewed = false;
    let reviews = 0;
    const fixture = () => ({
      from: now - 86400,
      to: now,
      summary: {
        blocked: 203,
        incidents: 2,
        bans: 1,
        ips: 1,
        falsePositives: reviewed ? 1 : 0,
        unappealed: reviewed ? 1 : 2,
        active: 1,
      },
      records: [
        {
          id: 12,
          ip: "8.8.8.8",
          scope: "web",
          reason: "repeated-sensitive-probe",
          started: now,
          expires: now + 3600,
          evidence: {
            threshold: "60 秒内 3 次",
            route: "env-file",
            count: 3,
            method: "GET",
            status: 404,
          },
          review: reviewed ? "false_positive" : "unappealed",
          pending: reviewed,
          mailed: now,
        },
      ],
      next: 0,
      state: { enabledAt: now - 86400, syncedAt: now },
    });
    await page.route("**/portal-api/security/guard?**", (route) =>
      route.fulfill({ json: fixture() }),
    );
    await page.route("**/portal-api/security/guard/review", async (route) => {
      reviews++;
      const body = route.request().postDataJSON();
      assert.equal(body.id, 12);
      assert.equal(body.review, "false_positive");
      reviewed = true;
      await route.fulfill({ json: { pending: true } });
    });
    await page.goto(base + "/security/");
    await page.getByRole("heading", { name: "防护与误封复核" }).waitFor();
    await page
      .getByRole("button", { name: "复核 / 解封", exact: true })
      .click();
    assert.equal(reviews, 0);
    await page.getByRole("button", { name: "确认处理此事件" }).click();
    await page.getByText("解封处理中", { exact: true }).waitFor();
    assert.equal(reviews, 1);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "导出周报数据" }).click();
    assert.match((await download).suggestedFilename(), /^qizhan-security-/);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 2,
      ),
      "mobile overflow",
    );
    // Email preview is separate, public, side-effect-free. Explicit click required.
    const guest = await browser.newContext({ serviceWorkers: "block" });
    const recovery = await guest.newPage();
    let redeems = 0;
    await recovery.route("**/portal-api/guard-recovery/inspect", (route) =>
      route.fulfill({
        json: {
          ip: "8.8.8.8",
          status: "ready",
          scope: "web",
          reason: "repeated-sensitive-probe",
          incident: 12,
        },
      }),
    );
    await recovery.route(
      "**/portal-api/guard-recovery/redeem",
      async (route) => {
        redeems++;
        await route.fulfill({
          json: { ip: "8.8.8.8", status: "done", scope: "web", incident: 12 },
        });
      },
    );
    await recovery.goto(
      base + "/portal-login/recover/#guard." + "a".repeat(64),
    );
    await recovery.getByRole("button", { name: "确认解封此 IP" }).waitFor();
    assert.equal(redeems, 0);
    await recovery.getByRole("button", { name: "确认解封此 IP" }).click();
    await recovery.getByRole("button", { name: "前往登录" }).waitFor();
    assert.equal(redeems, 1);
    assert.deepEqual(errors, []);
    await guest.close();
    await context.close();
    console.log(
      engine.name() +
        ": incident review, report download, mobile layout, explicit email recovery passed",
    );
  } finally {
    await browser.close();
  }
}
