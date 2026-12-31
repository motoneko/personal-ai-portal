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
    assert.equal(
      (
        await context.request.get(
          base + "/portal-api/status/vpn/health?range=1h",
        )
      ).status(),
      401,
    );
    const requests = [];
    await p.route("**/portal-api/status/vpn/health?*", (route) => {
      const span = new URL(route.request().url()).searchParams.get("range");
      requests.push(span);
      const width = { "1h": 60, "24h": 900, "7d": 7200, "30d": 21600 }[span];
      const at = 1800000000;
      const point = (i) => ({
        at: at - (9 - i) * width,
        metrics: {
          pps: i === 6 ? 21 : 0,
          cpu: 17,
          memory: 63,
          available: 882,
          high: 0,
          throttle: 0,
          ct: 0,
          rx: 0,
          tx: 0,
          segments: 901,
          retrans: 95,
          listenDrop: 0,
          rxError: 0,
        },
        peaks: i === 5 ? { client_hysteria2: 4121 } : undefined,
        checks: {
          client_tls443: [2, 2, 192],
          host_tls443: [2, 2, 32],
          client_tls8443: [2, 2, 106],
          host_tls8443: [2, 2, 22],
          client_quic8443: i === 6 ? [1, 2, 188] : [2, 2, 360],
          client_vless: [1, 1, 317],
          client_hysteria2: i === 5 ? [4, 4, 5110] : [1, 1, 230],
          host_quic8443: i === 4 ? [1, 1, 2000] : [2, 2, 9],
          client_vmess: [1, 1, 310],
          client_anytls: [1, 1, 204],
          client_ss: [1, 1, 285],
        },
      });
      return route.fulfill({
        json: {
          width,
          at,
          origin: {
            cdn: {
              count: 2,
              sampled: 1,
              medianUs: 178200,
              peakUs: 179000,
              events: 3,
              rx: 2000,
              tx: 250000,
            },
            tunnel: {
              count: 2,
              sampled: 2,
              medianUs: 2000,
              peakUs: 3000,
              events: 0,
              rx: 100,
              tx: 0,
              sites: ["SIN13", "SIN19"],
            },
          },
          clientAt: at,
          hostAt: at,
          live: { pps: 4, rx: 0, tx: 0, retrans: 8, throttle: 0 },
          bins: Array.from({ length: 10 }, (_, i) => point(i)),
          stale: span === "30d",
        },
      });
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
    const link = section.locator(".link-health");
    await link.getByText("直连质量", { exact: true }).waitFor();
    const origin = link.getByRole("region", { name: "Cloudflare 回源" });
    for (const value of [
      "SIN13 · SIN19",
      "178.2 ms",
      "2.00 Mbps",
      "3 段",
      "0 包",
      "增量覆盖 1 条持续连接",
    ]) {
      await origin.getByText(value, { exact: true }).waitFor();
    }
    await link.getByText("95.0%", { exact: true }).waitFor();
    await click("查看异常 (3)");
    await link.getByText(/电脑 UDP 8443 1\/2/).waitFor();
    assert(
      (await link.locator(".lh-point").innerText()).includes("PPS 超限 21"),
    );
    await link.screenshot({
      path: "test-results/direct-" + engine.name() + ".png",
    });
    assert.equal(await link.locator(".lh-plot .slow").count(), 2);
    await click("查看异常 (3)");
    await link.getByText(/电脑 Hysteria2 4121 ms/).waitFor();
    await link.getByText("已执行的探测均成功").waitFor();
    await click("查看异常 (3)");
    await link.getByText(/VPS UDP 8443 2000 ms/).waitFor();
    await click("回到最新");
    await click("30 天");
    await link.getByText(/采集已过期/).waitFor();
    assert.equal(await origin.count(), 0);
    assert.equal(
      await link.locator(".lh-counters strong").first().textContent(),
      "—",
    );
    await click("24 小时");
    await link.getByText(/每格 15 分钟/).waitFor();
    assert(requests.includes("30d"));
    assert(requests.includes("24h"));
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
    await click("7 天");
    await link.getByText(/每格 2 小时/).waitFor();
    await origin.getByText("SIN13 · SIN19").waitFor();
    await link.screenshot({
      path: "test-results/direct-phone-" + engine.name() + ".png",
    });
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
