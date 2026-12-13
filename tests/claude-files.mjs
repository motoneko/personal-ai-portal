import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "claude-files-"));
const project = "12345678-1234-1234-1234-123456789abc",
  base = "http://127.0.0.1:8290";
const root = path.join(temp, "workspaces"),
  dir = path.join(root, project);
await fs.mkdir(path.join(dir, "报告"), { recursive: true });
await fs.writeFile(path.join(dir, "报告", "你好.txt"), "Claude 产出\n");
await fs.writeFile(path.join(dir, ".env"), "do-not-expose");
const env = {
  ...process.env,
  CLAUDE_FILES_ROOT: root,
  CLAUDE_GATEWAY_KEY: "file-test-key-000000000000000000000000",
  PYTHONDONTWRITEBYTECODE: "1",
};
const worker = spawn(
  "python3",
  [
    "-c",
    "import sys,os;sys.path.insert(0,'deploy/claude-files');from server import Server;Server(('127.0.0.1',8293),os.environ['CLAUDE_FILES_ROOT'],os.environ['CLAUDE_GATEWAY_KEY']).serve_forever()",
  ],
  { env, stdio: "inherit" },
);
const portal = spawn(process.env.PORTAL_TEST_BINARY || "/tmp/portal", [], {
  env: {
    ...env,
    CLAUDE_FILES_URL: "http://127.0.0.1:8293",
    PORTAL_DB: path.join(temp, "portal.db"),
    PORTAL_LISTEN: "127.0.0.1:8290",
    PORTAL_ORIGIN: base,
    PORTAL_SECURE_COOKIE: "false",
    PORTAL_PASSWORD: "preview-only-password-not-for-production",
  },
  stdio: "ignore",
});
try {
  for (let i = 0; i < 60; i++) {
    try {
      if (
        (await fetch(base + "/portal-api/health")).ok &&
        (await fetch("http://127.0.0.1:8293/health")).ok
      )
        break;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.equal(
    (await fetch(base + `/portal-api/claude/projects/${project}/files`)).status,
    401,
  );
  for (const [name, engine, viewport] of [
    ["desktop", chromium, { width: 1440, height: 1000 }],
    ["iphone", webkit, { width: 390, height: 844 }],
  ]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport, serviceWorkers: "block" }),
        errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      let sockets = 0;
      await page.routeWebSocket(
        "**/portal-api/claude/terminals/*/socket*",
        (ws) => {
          sockets++;
          ws.send(
            JSON.stringify({
              type: "output",
              cursor: 1,
              reset: true,
              data: "Claude Code\r\n文件生成完成",
              cols: 80,
              rows: 24,
              exited: false,
            }),
          );
          ws.onMessage((raw) => {
            const m = JSON.parse(raw);
            if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
            else if (m.id)
              ws.send(JSON.stringify({ type: "ack", id: m.id, ok: true }));
          });
        },
      );
      await page.route("**/portal-api/claude/**", (route) => {
        const p = new URL(route.request().url()).pathname;
        if (
          p.includes("/files") ||
          p.includes("/download") ||
          p.endsWith("/archive")
        )
          return route.continue();
        const data = p.endsWith("/status")
          ? {
              auth: { loggedIn: true, method: "claude.ai" },
              active: { id: project, kind: "session" },
            }
          : p.endsWith("/projects")
            ? {
                projects: [
                  { id: project, name: "文件测试", updated: Date.now() },
                ],
              }
            : { sessions: [], more: false };
        return route.fulfill({ json: data });
      });
      await page.goto(base + "/claude/");
      await page
        .locator("#password")
        .fill("preview-only-password-not-for-production");
      await page.locator("#login-form button").click();
      await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
      await page.evaluate(
        () => (window.fileTerminal = document.querySelector(".xterm")),
      );
      await page.getByRole("button", { name: "项目文件", exact: true }).click();
      await page.getByRole("button", { name: "▸ 报告", exact: true }).click();
      await page.getByText("你好.txt", { exact: true }).waitFor();
      const filePromise = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "下载 你好.txt", exact: true })
        .click();
      const file = await filePromise;
      assert.equal(file.suggestedFilename(), "你好.txt");
      assert.equal(
        await fs.readFile(await file.path(), "utf8"),
        "Claude 产出\n",
      );
      await page.getByRole("button", { name: "上一级", exact: true }).click();
      const zipPromise = page.waitForEvent("download");
      await page
        .getByRole("button", { name: "下载当前目录 ZIP", exact: true })
        .click();
      const zip = await zipPromise;
      assert.match(zip.suggestedFilename(), /\.zip$/);
      const content = execFileSync(
        "python3",
        [
          "-c",
          "import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps(z.namelist(),ensure_ascii=False))",
          await zip.path(),
        ],
        { encoding: "utf8" },
      );
      assert.deepEqual(JSON.parse(content).sort(), ["报告/", "报告/你好.txt"]);
      await page.getByRole("button", { name: "▸ 报告", exact: true }).click();
      await page
        .getByRole("button", { name: "下载 你好.txt", exact: true })
        .waitFor();
      // Stale item disappears on server, surfaced as a readable error.
      await fs.rename(
        path.join(dir, "报告", "你好.txt"),
        path.join(dir, "报告", "renamed.txt"),
      );
      await page
        .getByRole("button", { name: "下载 你好.txt", exact: true })
        .click();
      await page
        .getByRole("alert")
        .filter({ hasText: "文件或项目不存在" })
        .waitFor();
      await fs.rename(
        path.join(dir, "报告", "renamed.txt"),
        path.join(dir, "报告", "你好.txt"),
      );
      await page.getByRole("button", { name: "刷新文件", exact: true }).click();
      await page.getByText("你好.txt", { exact: true }).waitFor();
      assert.equal(sockets, 1);
      assert.equal(
        await page.evaluate(
          () => window.fileTerminal === document.querySelector(".xterm"),
        ),
        true,
      );
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      );
      assert.deepEqual(errors, []);
      await page.screenshot({
        path: `test-results/claude-files-${name}.png`,
        fullPage: true,
      });
      console.log(
        "PASS " +
          name +
          ": actual authenticated files gateway, Unicode download, ZIP excludes hidden files, missing file recovery, same terminal/socket",
      );
    } finally {
      await browser.close();
    }
  }
} finally {
  portal.kill();
  worker.kill();
  await Promise.all(
    [portal, worker].map(
      (p) =>
        new Promise((resolve) =>
          p.exitCode !== null ? resolve() : p.once("exit", resolve),
        ),
    ),
  );
  await fs.rm(temp, { recursive: true, force: true });
}
