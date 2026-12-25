import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import { checkRecoveryAndCopy } from "./claude-recovery.mjs";
import { checkContextMenu } from "./claude-context-menu.mjs";
import { checkPresentation } from "./claude-presentation.mjs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
fs.mkdirSync("test-results", { recursive: true });
for (const [name, engine, viewport] of [
  ["desktop", chromium, { width: 1440, height: 1100 }],
  ["iphone", webkit, { width: 390, height: 844 }],
]) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
        viewport,
        serviceWorkers: "block",
      }),
      page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/claude/");
    assert.equal(await page.locator(".module-nav").count(), 0);
    assert.ok(!(await page.content()).includes("Claude 遥控台"));
    await page
      .locator("#password")
      .fill(
        process.env.PORTAL_TEST_PASSWORD ||
          "preview-only-password-not-for-production",
      );
    await page.locator("#login-form button").click();
    await page.locator(".claude-workspace").waitFor();
    let projects = [],
      sessions = [],
      loggedIn = false,
      active = null,
      ended = false,
      inputs = [],
      reads = 0,
      revoked = false;
    const project = "12345678-1234-1234-1234-123456789abc",
      login = "12345678-1234-1234-1234-123456789abd",
      sid = "12345678-1234-1234-1234-123456789abe";
    const sockets = new Set();
    let socketInputs = 0,
      socketConnections = 0,
      outputReads = 0,
      dropNextReceipt = false,
      stallProbe = false;
    const finishSockets = () => {
      for (const ws of sockets)
        ws.send(
          JSON.stringify({
            type: "output",
            cursor: 2,
            reset: false,
            data: "",
            cols: 100,
            rows: 30,
            exited: true,
          }),
        );
    };
    await page.routeWebSocket(
      "**/portal-api/claude/terminals/*/socket*",
      (ws) => {
        socketConnections++;
        sockets.add(ws);
        ws.onClose(() => sockets.delete(ws));
        ws.send(
          JSON.stringify({
            type: "output",
            cursor: 1,
            reset: true,
            data:
              active?.kind === "login"
                ? "Official login: https://claude.ai/oauth/authorize\r\nEnter code:"
                : "Claude Code\r\nReady > <img src=x onerror=alert(1)>",
            cols: 100,
            rows: 30,
            exited: ended,
          }),
        );
        ws.onMessage((raw) => {
          const m = JSON.parse(raw);
          if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
          else if (m.type === "input") {
            socketInputs++;
            inputs.push(m.data);
            if (dropNextReceipt) {
              dropNextReceipt = false;
              ws.close({ code: 1011, reason: "lost receipt fixture" });
              return;
            }
            ws.send(JSON.stringify({ type: "ack", id: m.id, ok: true }));
            if (active?.kind === "login" && m.data === "\r") {
              loggedIn = true;
              active = null;
              ended = true;
              finishSockets();
            }
          } else if (m.type === "resize") {
            assert.ok(m.cols >= 20 && m.rows >= 5);
            ws.send(JSON.stringify({ type: "ack", id: m.id, ok: true }));
          }
        });
      },
    );
    await page.route("**/portal-api/claude/**", async (route) => {
      const request = route.request(),
        url = new URL(request.url()),
        p = url.pathname.replace("/portal-api/claude", ""),
        body = request.postData() ? request.postDataJSON() : {};
      if (revoked)
        return route.fulfill({ status: 401, json: { error: "请先登录" } });
      let data;
      if (p === "/status" || p === "/auth/refresh")
        data = {
          auth: { loggedIn, method: loggedIn ? "claude.ai" : "none" },
          active,
        };
      else if (p === "/auth/login") {
        active = { id: login, kind: "login" };
        ended = false;
        data = active;
      } else if (p === "/projects") {
        if (request.method() === "POST") {
          data = { id: project, name: body.name, updated: Date.now() };
          projects.push(data);
        } else data = { projects };
      } else if (p === "/sessions") {
        if (request.method() === "POST") {
          data = {
            id: sid,
            project,
            name: body.name,
            updated: Date.now(),
            archived: 0,
          };
          sessions.push(data);
        } else {
          reads++;
          const offset = Number(url.searchParams.get("offset") || 0),
            items = sessions.filter(
              (s) =>
                Boolean(s.archived) ===
                (url.searchParams.get("archived") === "1"),
            );
          data = {
            sessions: items.slice(offset, offset + 5),
            more: items.length > offset + 5,
          };
        }
      } else if (p.endsWith("/start")) {
        active = { id: p.split("/")[2], kind: "session" };
        ended = false;
        data = active;
      } else if (p.endsWith("/output")) {
        outputReads++;
        if (stallProbe) return; // Deliberately leave recovery fetch pending.
        data = {
          cursor: 1,
          reset: url.searchParams.get("cursor") === "-1",
          data:
            url.searchParams.get("cursor") === "-1"
              ? active?.kind === "login"
                ? "Official login: https://claude.ai/oauth/authorize\r\nEnter code:"
                : "Claude Code\r\nReady > <img src=x onerror=alert(1)>"
              : "",
          cols: 100,
          rows: 30,
          exited: ended,
          exitCode: ended ? 0 : undefined,
        };
      } else if (p.endsWith("/input")) {
        inputs.push(body.data);
        if (p.includes(login) && body.data === "\r") {
          loggedIn = true;
          active = null;
          ended = true;
        }
        data = { ok: true };
      } else if (p.endsWith("/context")) {
        data = { available: false };
      } else if (p.endsWith("/resize")) {
        assert.ok(body.cols >= 20 && body.rows >= 5);
        data = { ok: true };
      } else if (p.endsWith("/stop")) {
        active = null;
        ended = true;
        finishSockets();
        data = { ok: true };
      } else if (p.endsWith("/archive")) {
        sessions.find((s) => s.id === p.split("/")[2]).archived = body.archived
          ? 1
          : 0;
        data = { ok: true };
      } else throw new Error("Unmocked " + p);
      await route.fulfill({ json: data });
    });
    await page.goto(base + "/claude/");
    await page.getByText("尚未登录 Claude 官方账号", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "登录 Claude", exact: true })
      .click();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await page.locator(".xterm-screen").click({ button: "right" });
    await page.locator(".claude-copy-menu").waitFor();
    assert.equal(await page.locator(".claude-copy-menu").getByText("AI 翻译").count(), 0);
    await page.getByLabel("关闭复制菜单").click();
    await page
      .getByLabel("终端输入", { exact: true })
      .fill("one-time-fixture-code");
    await page.getByRole("button", { name: "填入终端", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#claude-draft")?.value === "",
    );
    assert.ok(inputs.includes("one-time-fixture-code"));
    await page.getByRole("button", { name: "Enter", exact: true }).click();
    await page.getByText("已登录 Claude 官方账号", { exact: true }).waitFor();
    await page.getByLabel("新项目名称").fill("Cloud research");
    await page.getByRole("button", { name: "新建项目", exact: true }).click();
    await page.getByLabel("新会话名称").waitFor();
    await page.getByLabel("新会话名称").fill("Study session");
    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByRole("heading", { name: "Study session" }).waitFor();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await checkPresentation(page, name, () => socketConnections);
    await checkContextMenu(page, {inputs, count: () => socketConnections});
    await page.getByLabel("终端输入", { exact: true }).fill("/model");
    await page.getByRole("button", { name: "填入终端", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#claude-draft")?.value === "",
    );
    assert.ok(inputs.includes("/model"));
    assert.ok(socketInputs >= 3);
    assert.equal(outputReads, 0, "healthy terminal must not poll HTTP output");
    await page.getByRole("button", { name: "Enter", exact: true }).click();
    await page.getByRole("button", { name: "↑", exact: true }).click();
    await page.getByRole("button", { name: "中断", exact: true }).click();
    await page.getByRole("button", { name: "全屏", exact: true }).click();
    assert.equal(await page.locator(".module-nav").isVisible(), true);
    assert.equal(
      await page.locator("html").getAttribute("class"),
      "claude-fullscreen",
    );
    await page.getByRole("button", { name: "退出全屏", exact: true }).click();
    await checkRecoveryAndCopy(page, name, {
      sockets,
      inputs,
      count: () => socketConnections,
      dropReceipt: () => {
        dropNextReceipt = true;
      },
      stall: (value) => {
        stallProbe = value;
      },
    });
    await page.reload();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await page.waitForFunction(
      () =>
        document.querySelector(".claude-terminal")?.dataset.terminalTheme ===
        "paper",
    );
    assert.equal(await page.locator(".claude-terminal img").count(), 0);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () => document.documentElement.dataset.portalTheme === "dark",
    );
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".claude-stage"))
          .backgroundColor === "rgb(48, 56, 46)",
    );
    await page.screenshot({
      path: `test-results/claude-${name}.png`,
      fullPage: true,
    });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    page.on("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "结束终端", exact: true }).click();
    await page.getByText("终端已结束 · 会话可重新打开").waitFor();
    sessions.push(
      ...Array.from({ length: 6 }, (_, i) => ({
        id: "session-" + i,
        project,
        name: "History " + i,
        updated: Date.now(),
        archived: 0,
      })),
    );
    const before = reads;
    await page.locator(".claude-project-toggle").click();
    await page.locator(".claude-session").first().waitFor();
    assert.ok(reads > before);
    assert.equal(await page.locator(".claude-session").count(), 5);
    // Reopening an ended terminal with the same session ID must reconnect the live socket.
    await page.locator(".claude-session > button").first().click();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await page.getByRole("button", { name: "结束终端", exact: true }).click();
    await page.getByText("终端已结束 · 会话可重新打开").waitFor();
    if (name === "iphone")
      await page.getByRole("button", { name: "展开项目", exact: true }).click();
    await page.getByRole("button", { name: "加载更多", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".claude-session").length === 7,
    );
    await page
      .getByRole("button", { name: "归档", exact: true })
      .first()
      .click();
    await page.getByLabel("查看归档会话").check();
    await page.waitForFunction(
      () => document.querySelectorAll(".claude-session").length === 1,
    );
    await page.getByRole("button", { name: "恢复", exact: true }).waitFor();
    assert.equal(await page.locator(".claude-session").count(), 1);
    if (name === "iphone")
      await page.getByRole("button", { name: "终端全屏", exact: true }).click();
    await context.clearCookies();
    revoked = true;
    if (name !== "iphone")
      await page
        .getByRole("button", { name: "刷新登录状态", exact: true })
        .click();
    // In fullscreen, the regular status poll must still revoke and conceal
    // the terminal even though the background account controls are inert.
    await page.locator("#password").waitFor();
    assert.equal(await page.locator(".claude-workspace").count(), 0);
    assert.equal(await page.locator(".claude-terminal-mount").count(), 0);
    assert.equal(
      await page.evaluate(() => document.getElementById("app").inert),
      false,
    );
    assert.deepEqual(errors, []);
    console.log(
      name +
        ": Claude login, projects, native terminal, reconnect, fullscreen, archive, logout passed",
    );
  } finally {
    await browser.close();
  }
}
