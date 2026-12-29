import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = process.env.CLAUDE_LIVE_URL || "http://127.0.0.1:8190";
const fixture = "guest-test-only-password";
const button = (p, name) => p.getByRole("button", { name, exact: true });
const connected = "已连接 · 输入将发送到服务器上的 Claude";
const loggedOut = "分享已撤销或已过期，请联系分享者。";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  const owner = await browser.newPage({
    viewport: { width: 1440, height: 980 },
  });
  const guest = await browser.newPage({
    viewport: { width: 390, height: 844 },
    colorScheme: engine === webkit ? "dark" : "light",
  });
  const errors = [];
  for (const p of [owner, guest]) {
    p.setDefaultTimeout(10000);
    p.on("pageerror", (e) => errors.push(e.message));
  }
  const name = engine.name();
  try {
    await owner.goto(base + "/claude/");
    await owner
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await owner.locator("#login-form button").click();
    await owner.getByText("已登录 Claude 官方账号", { exact: true }).waitFor();
    await owner.getByLabel("新项目名称").fill("Share test " + name);
    await button(owner, "新建项目").click();
    await owner.getByLabel("新会话名称").fill("共享终端");
    await button(owner, "新建会话").click();
    await owner.getByText(connected).waitFor();
    const dialog = owner.getByRole("dialog");
    for (const interactive of [false, true]) {
      if (interactive) {
        owner.once("dialog", (d) => d.accept());
        await button(owner, "结束终端").click();
        await owner.getByText("终端已结束 · 会话可重新打开").waitFor();
        await button(
          owner.locator(".claude-session").filter({ hasText: "共享终端" }),
          "分享",
        ).click();
      } else {
        await button(owner, "分享会话").click();
      }
      await dialog.getByLabel("独立分享密码").fill(fixture);
      if (interactive) {
        await button(dialog, "完整操作").click();
        assert(await button(dialog, "生成分享链接").isDisabled());
        await dialog.getByRole("checkbox").check();
      }
      await dialog.screenshot({ path: "test-results/invite-" + name + ".png" });
      await button(dialog, "生成分享链接").click();
      const link = await dialog
        .getByLabel("分享链接", { exact: true })
        .inputValue();
      const u = new URL(link);
      assert.match(u.pathname, /^\/claude\/s\/[a-f0-9]{32}\/$/);
      assert.equal(u.hash.length, 65);
      assert(!link.includes(fixture));
      await button(dialog, "关闭").click();
      await guest.goto(link);
      await guest.getByLabel("分享密码").waitFor();
      assert(!guest.url().includes("#"));
      assert(!/Claude|共享终端/.test(await guest.locator("body").innerText()));
      await guest.screenshot({ path: "test-results/gate-" + name + ".png" });
      await guest.getByLabel("分享密码").fill("bad-password");
      await button(guest, "进入会话").click();
      await guest.getByText(/密码不正确/).waitFor();
      await guest.getByLabel("分享密码").fill(fixture);
      await button(guest, "进入会话").click();
      if (interactive) {
        await button(guest, "打开分享会话").click();
        await owner.getByText(connected).waitFor();
      }
      await guest
        .getByText(interactive ? connected : "已连接 · 仅查看", { exact: true })
        .waitFor();
      assert.equal(
        (
          await guest.request.get(base + "/portal-api/claude/projects")
        ).status(),
        401,
      );
      assert.equal(
        await guest.locator(".module-nav,.claude-projects").count(),
        0,
      );
      assert.equal(
        await guest.locator("#claude-draft").count(),
        Number(interactive),
      );
      const fits = await guest.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      );
      assert(fits, "guest controls fit a mobile viewport");
      await guest.screenshot({
        path: "test-results/guest-" + name + ".png",
        fullPage: true,
      });
      await button(guest, "网页全屏").click();
      await guest.locator(".is-terminal-fullscreen").waitFor();
      await button(guest, "退出网页全屏").click();
      if (interactive) {
        await guest.getByLabel("终端输入", { exact: true }).fill("hello-owner");
        await button(guest, "填入终端").click();
        await owner.waitForFunction(() =>
          document
            .querySelector(".xterm-rows")
            .textContent.includes("hello-owner"),
        );
        await guest.reload();
        await guest.getByText(connected).waitFor();
      } else {
        const s = await guest.request.post(base + u.pathname + "api/start", {
          headers: { Origin: base },
          data: {},
        });
        assert.equal(s.status(), 403);
        const code = await guest.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const url = new URL("api/socket?cursor=-1", location.href);
              url.protocol = "ws:";
              const ws = new WebSocket(url);
              const timeout = setTimeout(() => {
                ws.close();
                reject(Error("viewer input was not rejected"));
              }, 3500);
              ws.onopen = () =>
                ws.send(
                  JSON.stringify({
                    type: "input",
                    id: "guest-test",
                    data: "blocked",
                  }),
                );
              ws.onclose = (e) => {
                clearTimeout(timeout);
                resolve(e.code);
              };
            }),
        );
        assert.equal(code, 1008);
        await owner.locator(".xterm-helper-textarea").focus();
        await owner.keyboard.type("hello-viewer");
        await guest.waitForFunction(() =>
          document
            .querySelector(".xterm-rows")
            .textContent.includes("hello-viewer"),
        );
      }
      await button(owner, "分享管理").click();
      owner.once("dialog", (d) => d.accept());
      await button(dialog, "撤销").click();
      await guest.getByText(loggedOut).waitFor();
      assert.equal(await guest.locator(".xterm").count(), 0);
      assert.equal(
        (await guest.request.get(base + u.pathname + "api/info")).status(),
        401,
      );
      await button(dialog, "关闭").click();
      assert(await owner.getByText(connected).isVisible());
    }
    assert.deepEqual(errors, []);
    console.log(
      "PASS",
      name,
      "guest password, full-screen, isolated view and interactive PTY, revoke",
    );
  } catch (e) {
    for (const [p, k] of [
      [guest, "guest"],
      [owner, "owner"],
    ]) {
      console.log(
        k,
        (await p.locator("body").innerText())
          .slice(0, 320)
          .replace(/#[0-9a-f]{64}/g, "#[fragment]"),
      );
    }
    throw e;
  } finally {
    if (await button(owner, "结束终端").isVisible()) {
      owner.once("dialog", (d) => d.accept());
      await button(owner, "结束终端").click();
      await owner.getByText("终端已结束 · 会话可重新打开").waitFor();
    }
    await browser.close();
  }
}
