import assert from "node:assert/strict";
import fs from "node:fs/promises";
export async function checkContextMenu(page, fixture) {
  const count = fixture.count(),
    before = fixture.inputs.length;
  await page.evaluate(() => {
    window.menuTerminal = document.querySelector(".xterm");
    window.clipboardText = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: async () => "粘贴 fixture",
        writeText: async (text) => {
          window.clipboardText = text;
        },
      },
    });
  });
  const open = async () => {
    await page
      .locator(".xterm-screen")
      .click({ button: "right", position: { x: 20, y: 20 } });
    await page.locator(".claude-copy-menu.is-context-menu").waitFor();
  };
  const categories = {
    全选终端记录: "选择与复制",
    取消文字选择: "选择与复制",
    复制当前屏幕: "选择与复制",
    复制全部记录: "选择与复制",
    搜索终端历史: "历史与记录",
    "导出记录 TXT": "历史与记录",
    跳到记录顶部: "历史与记录",
    回到最新输出: "历史与记录",
    切换网页全屏: "终端与显示",
    退出全屏: "终端与显示",
    "中断当前命令（Ctrl+C）": "终端与显示",
  };
  const click = async (name) => {
    const target = page.getByRole("button", { name, exact: true });
    if (categories[name] && !(await target.isVisible()))
      await page
        .getByRole("button", { name: categories[name], exact: true })
        .click();
    await target.click();
  };
  await open();
  const translate = page
    .locator(".claude-copy-menu")
    .getByRole("button", { name: "AI 翻译", exact: true });
  assert.equal(await translate.isDisabled(), true);
  assert.equal(
    await page
      .getByRole("button", { name: "复制选中文字", exact: true })
      .isVisible(),
    true,
  );
  assert.equal(
    await page.getByRole("button", { name: "粘贴", exact: true }).isVisible(),
    true,
  );
  assert.equal(await page.locator(".claude-menu-submenu").count(), 0);
  await checkMenuAim(page);
  if (page.viewportSize().width >= 640) {
    const box = await page.locator(".xterm-screen").boundingBox();
    const scrollbar = await page
      .locator(".claude-terminal .scrollbar.vertical")
      .boundingBox();
    // Open near the right edge of the text, outside the persistent scrollbar.
    const right = Math.min(box.width - 10, scrollbar.x - box.x - 8);
    await page
      .locator(".xterm-screen")
      .click({ button: "right", position: { x: right, y: 20 } });
    await checkMenuAim(page, "left");
  }
  await click("全选终端记录");
  await click("复制选中文字");
  await page.getByText("已复制", { exact: true }).waitFor();
  assert.match(await page.evaluate(() => window.clipboardText), /Claude Code/);
  await click("粘贴");
  await page.waitForFunction(
    () => !document.querySelector(".claude-copy-menu"),
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(fixture.inputs.slice(before).join(""), "粘贴 fixture");
  await open();
  await page.evaluate(() => {
    navigator.clipboard.readText = async () => {
      throw Error("denied");
    };
  });
  await click("粘贴");
  await page.getByLabel("手动粘贴终端文字").fill("manual paste");
  await click("粘贴到终端");
  await open();
  await click("搜索终端历史");
  await page.getByLabel("搜索终端历史文字").fill("Claude");
  await click("下一个匹配");
  await page.getByText(/匹配 1 \/ /).waitFor();
  await click("复制选中文字");
  await page.getByText("已复制", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.clipboardText), "Claude");
  const downloadPromise = page.waitForEvent("download");
  await click("导出记录 TXT");
  const download = await downloadPromise;
  assert.match(download.suggestedFilename(), /^claude-terminal-.*\.txt$/);
  assert.match(await fs.readFile(await download.path(), "utf8"), /Claude Code/);
  await click("回到最新输出");
  await open();
  await click("切换网页全屏");
  await page.locator(".is-terminal-fullscreen").waitFor();
  await checkTranslation(page, fixture, translate);
  await open();
  const bounds = await page.locator(".claude-copy-menu").boundingBox(),
    viewport = page.viewportSize();
  assert.ok(
    bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= viewport.width + 1 &&
      bounds.y + bounds.height <= viewport.height + 1,
  );
  await click("退出全屏");
  await open();
  const priorInterrupts = fixture.inputs.filter((s) => s === "\x03").length;
  await click("中断当前命令（Ctrl+C）");
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(
    fixture.inputs.filter((s) => s === "\x03").length,
    priorInterrupts + 1,
  );
  await open();
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.portalTheme === "light" &&
      getComputedStyle(document.querySelector(".claude-menu-primary button"))
        .color === "rgb(121, 79, 39)",
  );
  await page.screenshot({
    path: `test-results/claude-menu-${page.viewportSize().width}.png`,
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.portalTheme === "dark" &&
      getComputedStyle(document.querySelector(".claude-menu-primary button"))
        .color === "rgb(238, 232, 217)",
  );
  await page.screenshot({
    path: `test-results/claude-menu-dark-${page.viewportSize().width}.png`,
  });
  await page.emulateMedia({ colorScheme: "light" });
  await click("关闭复制菜单");
  assert.equal(fixture.count(), count);
  assert.equal(
    await page.evaluate(
      () => window.menuTerminal === document.querySelector(".xterm"),
    ),
    true,
  );
  console.log(
    "PASS right-click: copy, paste, denied permission fallback, search, TXT, fullscreen, interrupt; same socket and terminal",
  );
}

async function checkTranslation(page, fixture, translate) {
  const requests = [],
    before = fixture.inputs.length;
  const endpoint = "**/portal-api/generate";
  await page.route(endpoint, async (route) => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 2)
      return route.fulfill({ status: 503, json: { error: "翻译暂不可用" } });
    return route.fulfill({
      json: { text: requests.length === 1 ? "代码\n<img src=x>" : "コード" },
    });
  });
  await page.waitForFunction(() =>
    document.querySelector(".xterm-rows")?.textContent.includes("Claude Code"),
  );
  await page.waitForFunction(
    () =>
      document.querySelector(".xterm-screen").offsetHeight > innerHeight * 0.65,
  );
  const row = await page.locator(".xterm-rows > div").first().boundingBox();
  const y = row.y + row.height / 2;
  await page.mouse.move(row.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(row.x + 90, y, { steps: 10 });
  await page.mouse.up();
  await page.mouse.click(row.x + 20, y, { button: "right" });
  await translate.waitFor();
  assert.equal(requests.length, 0);
  await translate.click({ timeout: 5000 });
  const dialog = page.getByRole("dialog", { name: "AI 翻译结果" });
  await dialog.getByText("代码 <img src=x>").waitFor({ timeout: 5000 });
  assert.equal(await dialog.locator("img").count(), 0);
  assert.equal(requests.length, 1);
  assert.match(requests[0].prompt, /^Claude[^\n]*$/);
  assert.doesNotMatch(requests[0].prompt, /Ready|img/);
  assert.deepEqual(requests[0], {
    mode: "translate",
    prompt: requests[0].prompt,
    targetLanguage: "auto",
  });
  const bounds = await dialog.boundingBox();
  assert.ok(
    bounds.x >= 0 &&
      bounds.y >= 0 &&
      bounds.x + bounds.width <= page.viewportSize().width + 1 &&
      bounds.y + bounds.height <= page.viewportSize().height + 1,
  );
  await page.screenshot({
    path: `test-results/claude-translation-${page.viewportSize().width}.png`,
  });
  await dialog.getByRole("button", { name: "复制译文" }).click();
  await dialog.getByText("已复制", { exact: true }).waitFor();
  assert.equal(
    await page.evaluate(() => window.clipboardText),
    "代码\n<img src=x>",
  );
  await dialog.getByLabel("翻译目标语言").selectOption("ja");
  await dialog.getByRole("alert").waitFor();
  await dialog.getByRole("button", { name: "重新翻译" }).click();
  await dialog.getByText("コード", { exact: true }).waitFor();
  assert.deepEqual(
    requests.slice(1),
    [1, 2].map(() => ({ ...requests[0], targetLanguage: "ja" })),
  );
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(fixture.inputs.length, before);
  assert.equal(await page.locator(".is-terminal-fullscreen").count(), 1);
  await page.unroute(endpoint);
}

async function checkMenuAim(page, expectedSide) {
  const group = (label) =>
    page.getByRole("button", { name: label, exact: true });
  await group("选择与复制").focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() =>
    document.activeElement?.closest(".claude-menu-submenu"),
  );
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".claude-menu-submenu").count(), 0);
  await group("选择与复制").click();
  await page
    .getByRole("button", { name: "复制当前屏幕", exact: true })
    .waitFor();
  if (page.viewportSize().width < 640) {
    await page.screenshot({
      path: "test-results/claude-menu-expanded-mobile.png",
    });
    const bounds = await page.locator(".claude-copy-menu").boundingBox();
    assert.ok(
      bounds.y >= 0 &&
        bounds.y + bounds.height <= page.viewportSize().height + 1,
    );
    await group("选择与复制").click();
    assert.equal(await page.locator(".claude-menu-submenu").count(), 0);
    await group("历史与记录").click();
    assert.equal(
      await group("选择与复制").getAttribute("aria-expanded"),
      "false",
    );
    await group("历史与记录").click();
    return;
  }
  if (expectedSide)
    assert.equal(
      await page.locator(".claude-menu-submenu").getAttribute("data-side"),
      expectedSide,
    );
  await page.screenshot({
    path: `test-results/claude-menu-expanded-${expectedSide || "right"}.png`,
  });
  // Cross the next category diagonally toward the active submenu.
  const row = await group("选择与复制").boundingBox(),
    sub = await page.locator(".claude-menu-submenu").boundingBox();
  const right = sub.x > row.x,
    start = {
      x: right ? row.x + 30 : row.x + row.width - 30,
      y: row.y + row.height / 2,
    };
  await page.mouse.move(start.x, start.y);
  const end = {
    x: right ? sub.x + 20 : sub.x + sub.width - 20,
    y: sub.y + sub.height - 24,
  };
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(
      start.x + ((end.x - start.x) * i) / 8,
      start.y + ((end.y - start.y) * i) / 8,
    );
    assert.equal(
      await group("选择与复制").getAttribute("aria-expanded"),
      "true",
      "diagonal pointer must keep the intended submenu",
    );
  }
  await page.waitForTimeout(380);
  assert.equal(await group("选择与复制").getAttribute("aria-expanded"), "true");
  // Intentional move to a sibling away from the cone must switch promptly.
  await group("历史与记录").hover({ position: { x: 20, y: 20 } });
  await page.waitForFunction(() =>
    document.querySelector('[aria-label="历史与记录"].claude-menu-submenu'),
  );
  await group("历史与记录").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".claude-menu-submenu").count(), 0);
  assert.equal(await page.locator(".claude-copy-menu").count(), 1);
}
