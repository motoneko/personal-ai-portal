import { chromium, webkit } from "playwright";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
const base = "http://127.0.0.1:8090";
await mkdir("test-results", { recursive: true });
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  const context = await browser.newContext({
    serviceWorkers: "block",
    viewport: { width: 1440, height: 1050 },
  });
  const p = await context.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  try {
    const id = "4fc85f92-424b-4880-bf85-d93dca93fed7";
    const rows = [
      {
        id,
        source: "192.0.2.5",
        protocol: "VMess",
        route: "cdn",
        entry: "island.example",
        target: "docs.example",
        ip: "203.0.113.11",
        network: "tcp",
        port: 443,
        up: 14788,
        down: 3829104,
        upload: 108993,
        download: 48888409,
        start: new Date().toISOString(),
        heartbeat: { count: 20, miss: 1, rttMs: 112 },
      },
      {
        id: "49d32bd4-fde2-40e2-9a56-da4ca5d64066",
        protocol: "Hysteria2",
        source: "192.0.2.17",
        route: "direct",
        entry: "island.example",
        target: "",
        ip: "198.51.100.10",
        network: "udp",
        port: 443,
        up: 1438,
        down: 842,
        upload: 9231,
        download: 11892,
        start: new Date().toISOString(),
      },
      {
        id: "d0b91d5b-c357-40a4-b562-e3ebc18d0deb",
        source: "192.0.2.6",
        protocol: "VLESS",
        route: "backbone",
        entry: "tunnel.example",
        target: "",
        ip: "",
        port: 16114,
        network: "udp",
        probe: true,
        datagram: { count: 40, miss: 2, rttMs: 86 },
        up: 12,
        down: 11,
        upload: 691,
        download: 658,
        start: new Date().toISOString(),
      },
    ];
    let polls = 0,
      deleted = [],
      failure = false,
      limited = false;
    assert.equal(
      (await context.request.get(base + "/portal-api/status/vpn")).status(),
      401,
    );
    await p.route("**/portal-api/status/vpn", (r) => {
      polls++;
      return failure
        ? r.fulfill({ status: 503, json: { error: "采集服务暂时离线" } })
        : r.fulfill({ json: { rows, limited, at: new Date().toISOString() } });
    });
    await p.route("**/portal-api/status/vpn/close", (r) => {
      assert.equal(r.request().method(), "POST");
      deleted.push(r.request().postDataJSON());
      rows.shift();
      return r.fulfill({ json: { ok: true } });
    });
    await p.goto(base + "/status/#vpn");
    await p
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await p.locator("#login-form button").click();
    const section = p.locator("#vpn");
    const click = (name) =>
      section.getByRole("button", { name, exact: true }).click();
    await section.getByText("docs.example", { exact: true }).waitFor();
    const text = await section.innerText();
    for (const token of [
      "tunnel.example",
      "island.example",
      "198.51.100.10",
      "心跳超时 5.0%",
      "丢包 5.0%",
      "无端点样本",
      "3.7 MiB/s",
    ])
      assert(text.includes(token), token);
    await section.scrollIntoViewIfNeeded();
    await section.screenshot({
      path: "test-results/vpn-" + engine.name() + ".png",
    });
    const script = await readFile("web/vpn-target.js", "utf8");
    const digest = createHash("sha256").update(script).digest("base64");
    let attempts = 0;
    await p.route("**/portal-api/status/vpn/target?*", (r) => {
      assert.equal(
        r.request().url(),
        base + "/portal-api/status/vpn/target?id=" + id,
      );
      return r.fulfill({
        contentType: "text/html",
        headers: {
          "Content-Security-Policy":
            "sandbox allow-scripts; default-src 'none'; script-src 'sha256-" +
            digest +
            "'; connect-src https://docs.example; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
        },
        body:
          '<!doctype html><body data-origin="' +
          base +
          '" data-host="docs.example"><script>' +
          script +
          "</script>",
      });
    });
    await context.addCookies([
      {
        name: "secret",
        value: "never-send",
        url: "https://docs.example/",
        secure: true,
        sameSite: "None",
      },
    ]);
    await p.route("https://docs.example/**", async (r) => {
      assert.equal(r.request().url(), "https://docs.example/");
      assert.equal(r.request().method(), "HEAD");
      const headers = await r.request().allHeaders();
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.referer, undefined);
      return ++attempts === 2 ? r.abort() : r.fulfill({ status: 204 });
    });
    await click("检测目标 docs.example");
    assert.equal(attempts, 0);
    await click("开始检测");
    await section
      .getByText(/请求失败 1\/6（16.7%）/)
      .waitFor({ timeout: 14000 });
    assert.equal(attempts, 6);
    await click("关闭");
    await click("检测域名链路");
    await section.getByText(/未确认经过本机 VPN/).waitFor();
    await click("停止检测");
    await click("暂停更新");
    const frozen = polls;
    await p.waitForTimeout(2200);
    assert.equal(polls, frozen);
    await section.getByLabel("入口线路").selectOption("backbone");
    assert.equal(await section.locator("article").count(), 1);
    await section.getByLabel("入口线路").selectOption("");
    await section.getByLabel("搜索连接").fill("docs.");
    assert.equal(await section.locator("article").count(), 1);
    await click("断开 docs.example");
    await click("取消");
    assert.deepEqual(deleted, []);
    await p.setViewportSize({ width: 390, height: 844 });
    await section.getByLabel("搜索连接").fill("");
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await section.screenshot({
      path: "test-results/vpn-mobile-" + engine.name() + ".png",
    });
    await click("断开 docs.example");
    await click("确认断开");
    await section
      .getByText("docs.example", { exact: true })
      .waitFor({ state: "hidden" });
    assert.deepEqual(deleted, [{ id }]);
    assert.equal(await section.locator("article").count(), 2);
    limited = true;
    await click("刷新连接");
    await section.getByText(/当前仅读取旧入口/).waitFor();
    assert.equal(await section.locator("a[download]").count(), 0);
    failure = true;
    await click("继续更新");
    await section.getByText("采集服务暂时离线").waitFor();
    assert.equal(await section.locator("article").count(), 0);
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        engine.name() +
        ": VPN domains, metrics, scoped probes, pause, filters, targeted disconnect and offline state",
    );
  } finally {
    await browser.close();
  }
}
