import assert from "node:assert/strict";

export async function checkPresentation(page, name, connectionCount) {
  const count = connectionCount();
  await page.evaluate(() => {
    window.originalTerminal = document.querySelector(".xterm");
  });
  await page.getByLabel("终端输入", { exact: true }).fill("保留这份草稿");
  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  await page
    .getByRole("combobox", { name: "终端配色", exact: true })
    .selectOption("midnight");
  await page
    .getByRole("combobox", { name: "终端字体", exact: true })
    .selectOption("courier");
  const slider = (label, value) =>
    page.getByLabel(label, { exact: true }).evaluate((el, value) => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      ).set.call(el, String(value));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }, value);
  await slider("终端字号", 20);
  await slider("终端行距", 1.5);
  await page
    .getByRole("combobox", { name: "光标形状", exact: true })
    .selectOption("underline");
  await page.getByLabel("光标闪烁", { exact: true }).uncheck();
  await page.locator(".xterm-helper-textarea").focus();
  await page.waitForFunction(
    () => !!document.querySelector(".xterm-cursor-underline"),
  );
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".xterm-rows")).fontSize ===
      "20px",
  );
  const rendered = await page.evaluate(() => ({
    background: getComputedStyle(document.querySelector(".claude-terminal"))
      .backgroundColor,
    font: getComputedStyle(document.querySelector(".xterm-rows")).fontFamily,
    rowHeight: document
      .querySelector(".xterm-rows > div")
      .getBoundingClientRect().height,
    settings: JSON.parse(
      localStorage.getItem("qizhan.claude.terminal-style.v1"),
    ),
  }));
  assert.equal(rendered.background, "rgb(17, 24, 39)");
  const selectionColor = () =>
    page
      .locator("#claude-draft")
      .evaluate((el) => getComputedStyle(el, "::selection").backgroundColor);
  assert.equal(await selectionColor(), "rgb(128, 82, 31)");
  assert.match(rendered.font, /Courier/);
  assert.ok(rendered.rowHeight >= 28, "line spacing must change rendered rows");
  assert.deepEqual(rendered.settings, {
    theme: "midnight",
    font: "courier",
    fontSize: 20,
    lineHeight: 1.5,
    cursor: "underline",
    blink: false,
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () => document.documentElement.dataset.portalTheme === "dark",
  );
  assert.equal(
    await page
      .locator(".claude-terminal")
      .evaluate((e) => getComputedStyle(e).backgroundColor),
    "rgb(17, 24, 39)",
    "explicit theme must not change with system appearance",
  );
  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  // Page fullscreen must never request browser fullscreen, even on desktop.
  await page.evaluate(() => {
    window.nativeRequests = 0;
    window.originalRequestFullscreen = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (...args) {
      window.nativeRequests++;
      return window.originalRequestFullscreen.apply(this, args);
    };
  });
  await page.getByRole("button", { name: "网页全屏", exact: true }).click();
  await page
    .getByRole("button", { name: "退出网页全屏", exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  assert.equal(await page.evaluate(() => window.nativeRequests), 0);
  await page.waitForFunction(() => {
    const rect = document
      .querySelector(".is-terminal-fullscreen")
      .getBoundingClientRect();
    return (
      Math.abs(rect.width - visualViewport.width) < 2 &&
      Math.abs(rect.height - visualViewport.height) < 2
    );
  });
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.press("Escape");
  assert.equal(
    await page.locator(".is-terminal-fullscreen").count(),
    1,
    "terminal Escape stays available to Claude",
  );
  await page.screenshot({ path: `test-results/claude-web-full-${name}.png` });
  await page.getByRole("button", { name: "退出网页全屏", exact: true }).focus();
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => !document.querySelector(".is-terminal-fullscreen"),
  );
  assert.equal(
    await page.evaluate(
      () => document.activeElement?.dataset.terminalFullscreen,
    ),
    "web",
  );
  assert.equal(
    await page.evaluate(() => document.getElementById("app").inert),
    false,
  );
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "保留这份草稿",
  );
  assert.equal(
    connectionCount(),
    count,
    "page fullscreen must keep the live connection",
  );
  assert.equal(
    await page.evaluate(
      () => window.originalTerminal === document.querySelector(".xterm"),
    ),
    true,
  );
  // Also cover the explicit exit button, independent of Escape.
  await page.getByRole("button", { name: "网页全屏", exact: true }).click();
  await page.getByRole("button", { name: "退出网页全屏", exact: true }).click();
  await page.evaluate(() => {
    Element.prototype.requestFullscreen = window.originalRequestFullscreen;
  });
  // Exercise iPhone's viewport fallback even if the test engine offers fullscreen.
  if (name === "iphone")
    await page.evaluate(() =>
      Object.defineProperty(document, "fullscreenEnabled", {
        configurable: true,
        value: false,
      }),
    );
  await page.getByRole("button", { name: "终端全屏", exact: true }).click();
  await page.locator(".is-terminal-fullscreen").waitFor();
  if (name === "desktop")
    await page.waitForFunction(() =>
      document.fullscreenElement?.classList.contains("is-terminal-fullscreen"),
    );
  const full = await page.evaluate(() => {
    const host = document.querySelector(".is-terminal-fullscreen"),
      r = host.getBoundingClientRect();
    return {
      width: r.width,
      height: r.height,
      vw: visualViewport.width,
      vh: visualViewport.height,
      inert: document.getElementById("app").inert,
      parent: host.parentElement.tagName,
    };
  });
  assert.equal(full.parent, "BODY");
  assert.equal(full.inert, true);
  assert.ok(
    Math.abs(full.width - full.vw) <= 2 && Math.abs(full.height - full.vh) <= 2,
    "terminal should fill the visible viewport",
  );
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).isVisible(),
    false,
  );
  await page.getByRole("button", { name: "输入工具", exact: true }).click();
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "保留这份草稿",
  );
  await page.getByRole("button", { name: "收起输入工具", exact: true }).click();
  await page.screenshot({
    path: `test-results/claude-terminal-full-${name}.png`,
  });
  if (name === "iphone") {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.waitForFunction(
      () =>
        Math.abs(
          document
            .querySelector(".is-terminal-fullscreen")
            .getBoundingClientRect().height - visualViewport.height,
        ) < 2,
    );
    await page.locator(".xterm-helper-textarea").focus();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.locator(".is-terminal-fullscreen").count(),
      1,
      "Escape must still reach the native CLI in viewport fullscreen",
    );
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("button", { name: "退出终端全屏", exact: true }).click();
  await page.waitForFunction(
    () => !document.querySelector(".is-terminal-fullscreen"),
  );
  assert.equal(
    await page.evaluate(() => document.getElementById("app").inert),
    false,
  );
  assert.equal(
    await page.evaluate(
      () => window.originalTerminal === document.querySelector(".xterm"),
    ),
    true,
    "fullscreen/style changes must keep the same xterm DOM",
  );
  assert.equal(
    connectionCount(),
    count,
    "presentation must not reconnect the terminal",
  );
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "保留这份草稿",
  );
  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  await page.screenshot({
    path: `test-results/claude-terminal-settings-${name}.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "恢复默认", exact: true }).click();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".claude-terminal"))
        .backgroundColor === "rgb(35, 40, 33)",
  );
  await page
    .getByRole("combobox", { name: "终端配色", exact: true })
    .selectOption("paper");
  await page.waitForFunction(
    () =>
      document.querySelector(".claude-terminal").dataset.terminalTheme ===
      "paper",
  );
  assert.equal(await selectionColor(), "rgb(255, 209, 118)");
  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  console.log(
    `PASS ${name}: web/native terminal fullscreen, native/fallback exit, live appearance, rendered typography, draft/DOM/socket preservation and preferences`,
  );
}
