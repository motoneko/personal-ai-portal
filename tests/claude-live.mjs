import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import {
  installRecoveryFixture,
  verifyLiveRecovery,
} from "./claude-live-recovery.mjs";
const base = process.env.CLAUDE_LIVE_URL || "http://127.0.0.1:8190";
for (const [name, engine] of [
  ["chromium", chromium],
  ["webkit", webkit],
]) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
      serviceWorkers: "block",
      viewport:
        name === "webkit"
          ? { width: 390, height: 844 }
          : { width: 1440, height: 1000 },
    });
    const page = await context.newPage(),
      errors = [],
      wsFrames = [],
      outputRequests = [];
    let connections = 0;
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (r.url().includes("/output?")) outputRequests.push(r.url());
    });
    page.on("websocket", (ws) => {
      connections++;
      ws.on("framereceived", (event) => {
        try {
          wsFrames.push(JSON.parse(event.payload.toString()));
        } catch {}
      });
    });
    await installRecoveryFixture(page);
    await page.goto(base + "/claude/");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.getByText("已登录 Claude 官方账号", { exact: true }).waitFor();
    await page.getByLabel("新项目名称").fill("Live " + name);
    await page.getByRole("button", { name: "新建项目", exact: true }).click();
    await page.getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    const originalConnections = connections;
    await page.evaluate(() => {
      window.originalTerminal = document.querySelector(".xterm");
    });
    await page.getByRole("button", { name: "显示设置", exact: true }).click();
    await page
      .getByRole("combobox", { name: "终端配色", exact: true })
      .selectOption("midnight");
    await page
      .getByRole("combobox", { name: "终端字体", exact: true })
      .selectOption("courier");
    await page.getByRole("button", { name: "显示设置", exact: true }).click();
    const webFullscreen = process.env.CLAUDE_TEST_REDRAW === "true";
    await page
      .getByRole("button", {
        name: webFullscreen ? "网页全屏" : "终端全屏",
        exact: true,
      })
      .click();
    if (webFullscreen)
      assert.equal(
        await page.evaluate(() => document.fullscreenElement === null),
        true,
      );
    await page.locator(".is-terminal-fullscreen").waitFor();
    const terminal = page.locator(".xterm-helper-textarea");
    await terminal.focus();
    const start = Date.now();
    const typing = page.keyboard.type("qizhan-live-1234567890", { delay: 5 });
    const resizing =
      process.env.CLAUDE_TEST_REDRAW === "true"
        ? page.setViewportSize(
            name === "webkit"
              ? { width: 430, height: 760 }
              : { width: 1280, height: 900 },
          )
        : Promise.resolve();
    await Promise.all([typing, resizing]);
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-screen")
        ?.textContent.includes("qizhan-live-1234567890"),
    );
    const elapsed = Date.now() - start;
    assert.ok(wsFrames.some((m) => m.type === "ack"));
    assert.equal(
      outputRequests.length,
      0,
      "healthy terminal must receive pushed output without HTTP polling",
    );
    await page
      .getByRole("button", {
        name: webFullscreen ? "退出网页全屏" : "退出终端全屏",
        exact: true,
      })
      .click();
    assert.equal(
      connections,
      originalConnections,
      "presentation must preserve live socket",
    );
    assert.equal(
      await page.evaluate(
        () => window.originalTerminal === document.querySelector(".xterm"),
      ),
      true,
    );
    await terminal.focus();
    await page.keyboard.type("-after-fullscreen", { delay: 5 });
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-screen")
        ?.textContent.includes("-after-fullscreen"),
    );
    await verifyLiveRecovery(page);
    await page.reload();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    // xterm pauses its renderer outside the viewport. On a narrow page the
    // terminal is below the fold after reload; reveal it before checking DOM.
    await page.locator(".claude-terminal").scrollIntoViewIfNeeded();
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-screen")
        ?.textContent.includes("qizhan-live-1234567890"),
    );
    assert.equal(
      await page
        .locator(".claude-terminal")
        .evaluate((e) => getComputedStyle(e).backgroundColor),
      "rgb(17, 24, 39)",
    );
    page.on("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "结束终端", exact: true }).click();
    await page.getByText("终端已结束 · 会话可重新打开").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${name}${process.env.CLAUDE_TEST_REDRAW === "true" ? " continuous redraw + concurrent resize" : ""}: real browser -> portal WebSocket -> signed runtime -> PTY; echo ${elapsed}ms including paced typing, no HTTP output polling, automatic lost-receipt recovery without replay, live quality, reconnect snapshot and stop`,
    );
  } finally {
    await browser.close();
  }
}

if (process.env.CLAUDE_TEST_REDRAW !== "true") {
  await import("./claude-share.mjs");
}
