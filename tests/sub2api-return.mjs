import { chromium } from "playwright";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
const dir = await mkdtemp(join(tmpdir(), "portal-return-test-"));
let version = 1;
const upstream = createServer((req, res) => {
  if (req.url.startsWith("/api/")) {
    res.setHeader("Content-Type", "application/json");
    res.end('{"upstream":true}');
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(
    `<!DOCTYPE html><HTML><HEAD><title>Upstream ${version}</title><style>a{display:none!important}body{margin:0}#app{height:110vh}</style></HEAD><BODY><main id="app"><h1>Version ${version}</h1><button id="route">Switch route</button></main><script>document.querySelector('#route').onclick=()=>{history.pushState({},'', '/admin/settings');document.querySelector('#app').innerHTML='<h1>Settings</h1>'}</script></BODY></HTML>`,
  );
});
await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
const reserve = createServer();
await new Promise((r) => reserve.listen(0, "127.0.0.1", r));
const port = reserve.address().port;
await new Promise((r) => reserve.close(r));
const base = `http://127.0.0.1:${port}`;
const portal = spawn(process.env.PORTAL_TEST_BINARY || "/tmp/portal", [], {
  stdio: "ignore",
  env: {
    ...process.env,
    PORTAL_DB: join(dir, "portal.db"),
    PORTAL_PASSWORD: "return-link-test-only",
    PORTAL_ORIGIN: base,
    PORTAL_LISTEN: `127.0.0.1:${port}`,
    PORTAL_SECURE_COOKIE: "false",
    PORTAL_PRIVATE_UPSTREAM_UI: "true",
    UPSTREAM_URL: `http://127.0.0.1:${upstream.address().port}`,
  },
});
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(base + "/portal-api/health")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const c = await browser.newContext(),
    p = await c.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(base + "/admin/dashboard");
  await p.locator("#password").waitFor();
  assert.equal(await p.locator("#qizhan-return-home").count(), 0);
  assert.equal(
    (await c.request.get(base + "/portal-assets/sub2api-return.js")).status(),
    401,
  );
  assert.equal(
    (
      await c.request.post(base + "/portal-api/login", {
        headers: { Origin: base },
        data: { password: "return-link-test-only" },
      })
    ).status(),
    200,
  );
  await p.goto(base + "/admin/dashboard");
  const home = () => p.getByRole("link", { name: "返回栖站首页", exact: true });
  await home().waitFor();
  assert.ok(await home().isVisible());
  await p.locator("#route").click();
  await p.getByRole("heading", { name: "Settings" }).waitFor();
  assert.ok(await home().isVisible());
  assert.equal(await p.locator("#qizhan-return-home").count(), 1);
  await home().click();
  await p.getByRole("button", { name: "退出登录", exact: true }).waitFor();
  assert.equal(new URL(p.url()).pathname, "/");
  version = 2;
  await p.goto(base + "/login");
  await home().waitFor();
  assert.equal(await p.title(), "Upstream 2");
  await p.setViewportSize({ width: 390, height: 844 });
  const box = await home().boundingBox();
  assert.ok(
    box.width >= 44 &&
      box.height >= 44 &&
      box.x >= 0 &&
      box.y + box.height <= 844,
  );
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth > innerWidth),
    false,
  );
  assert.deepEqual(
    await (await c.request.get(base + "/api/v1/profile")).json(),
    { upstream: true },
  );
  await mkdir("test-results", { recursive: true });
  await p.screenshot({ path: "test-results/sub2api-return-mobile.png" });
  await c.request.post(base + "/portal-api/logout", {
    data: {},
    headers: { Origin: base },
  });
  await p.reload();
  await p.locator("#password").waitFor();
  assert.equal(await p.locator("#qizhan-return-home").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS Sub2API return: actual proxy injection across upstream versions, SPA routes, CSS isolation, home navigation, mobile, unchanged API and logout privacy",
  );
} finally {
  await browser.close();
  portal.kill("SIGTERM");
  await new Promise((r) =>
    portal.exitCode !== null ? r() : portal.once("exit", r),
  );
  await new Promise((r) => upstream.close(r));
  await rm(dir, { recursive: true, force: true });
}
