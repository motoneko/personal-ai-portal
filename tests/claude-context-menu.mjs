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
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await open();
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
