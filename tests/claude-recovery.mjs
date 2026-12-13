import assert from "node:assert/strict";
export async function checkRecoveryAndCopy(page, name, fixture) {
  const connected = () =>
    page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
  await page.evaluate(() => {
    window.recoveryTerminal = document.querySelector(".xterm");
  });
  await page.waitForFunction(
    () =>
      Number(document.querySelector(".claude-quality")?.dataset.samples) > 0,
  );
  assert.match(
    await page.locator(".claude-quality").textContent(),
    /延迟 \d+ ms/,
  );
  assert.match(
    await page.locator(".claude-quality").textContent(),
    /丢包 0.0%/,
  );
  const before = fixture.count();
  await page.getByLabel("终端输入", { exact: true }).fill("run-once-fixture");
  fixture.dropReceipt();
  await page.getByRole("button", { name: "填入终端", exact: true }).click();
  await page.getByText(/断连前有输入未确认/).waitFor();
  await connected();
  assert.ok(
    fixture.count() > before,
    "lost receipt must automatically recover",
  );
  assert.equal(
    fixture.inputs.filter((s) => s === "run-once-fixture").length,
    1,
  );
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "run-once-fixture",
  );
  await page.getByRole("button", { name: "知道了", exact: true }).click();
  await page.getByRole("button", { name: "网页全屏", exact: true }).click();
  fixture.stall(true);
  for (let round = 0; round < 2; round++) {
    const count = fixture.count();
    for (const socket of [...fixture.sockets])
      socket.close({ code: 1011, reason: "temporary network fixture" });
    await page.getByText(/连接已中断，正在自动重连/).waitFor();
    assert.equal(
      await page.locator(".claude-quality").getAttribute("data-level"),
      "0",
    );
    await connected();
    assert.ok(fixture.count() > count);
    assert.equal(await page.locator(".is-terminal-fullscreen").count(), 1);
    assert.equal(
      await page.evaluate(
        () => window.recoveryTerminal === document.querySelector(".xterm"),
      ),
      true,
    );
  }
  fixture.stall(false);
  await page.evaluate(() => {
    window.clipboardText = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.clipboardText = text;
        },
      },
    });
  });
  const copy = async (name) => {
    const target = page.getByRole("button", { name, exact: true });
    if (
      ["复制当前屏幕", "复制全部记录"].includes(name) &&
      !(await target.isVisible())
    )
      await page
        .getByRole("button", { name: "选择与复制", exact: true })
        .click();
    await target.click();
  };
  await copy("复制");
  await copy("复制当前屏幕");
  await page.getByText("已复制", { exact: true }).waitFor();
  assert.match(await page.evaluate(() => window.clipboardText), /Claude Code/);
  assert.doesNotMatch(await page.evaluate(() => window.clipboardText), /\x1b/);
  await copy("复制全部记录");
  assert.match(await page.evaluate(() => window.clipboardText), /Ready/);
  await copy("关闭复制菜单");
  const row = await page.locator(".xterm-rows > div").first().boundingBox();
  await page.mouse.move(row.x + 1, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 90, row.y + row.height / 2, { steps: 10 });
  await page.mouse.up();
  const inputCount = fixture.inputs.length;
  await page.keyboard.press("Control+c");
  await page.getByText("已复制", { exact: true }).waitFor();
  assert.match(await page.evaluate(() => window.clipboardText), /Claude/);
  assert.equal(
    fixture.inputs.length,
    inputCount,
    "copy selection must not send Ctrl-C to Claude",
  );
  await copy("复制选中文字");
  assert.match(await page.evaluate(() => window.clipboardText), /Claude/);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw Error("denied fixture");
    };
    window.originalExecCommand = document.execCommand;
    document.execCommand = () => false;
  });
  await copy("复制当前屏幕");
  await page.getByLabel("手动复制终端文字").waitFor();
  assert.match(
    await page.getByLabel("手动复制终端文字").inputValue(),
    /Claude Code/,
  );
  const bounds = await page.locator(".claude-copy-menu").boundingBox();
  const viewport = page.viewportSize();
  assert.ok(
    bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1,
    "copy menu must fit the phone viewport",
  );
  await page.screenshot({ path: `test-results/claude-copy-${name}.png` });
  await copy("关闭复制菜单");
  await page.evaluate(() => {
    document.execCommand = window.originalExecCommand;
  });
  await copy("退出网页全屏");
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "run-once-fixture",
  );
  console.log(
    `PASS ${name}: lost ACK and repeated disconnect auto-recovery, hanging probe, no input replay, same full-screen terminal/draft, selection/screen/history copy and denied-clipboard fallback`,
  );
}
