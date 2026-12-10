import assert from "node:assert/strict";
export async function installRecoveryFixture(page) {
  await page.addInitScript(() => {
    const NativeSocket = WebSocket;
    window.liveFixtureSockets = [];
    window.liveFixtureInputs = [];
    window.WebSocket = class extends NativeSocket {
      constructor(...args) {
        super(...args);
        window.liveFixtureSockets.push(this);
        this.addEventListener("message", (e) => {
          const m = JSON.parse(e.data);
          if (m.type === "ack" && m.id === this.dropReceipt) {
            e.stopImmediatePropagation();
            this.close();
          }
        });
      }
      send(raw) {
        const m = JSON.parse(raw);
        if (m.type === "input") {
          window.liveFixtureInputs.push(m.data);
          if (window.dropNextInputReceipt) {
            window.dropNextInputReceipt = false;
            this.dropReceipt = m.id;
          }
        }
        return super.send(raw);
      }
    };
  });
}
export async function verifyLiveRecovery(page) {
  await page.getByLabel("终端输入", { exact: true }).fill("-lost-ack-once");
  const before = await page.evaluate(() => window.liveFixtureSockets.length);
  await page.evaluate(() => {
    window.dropNextInputReceipt = true;
  });
  await page.getByRole("button", { name: "填入终端", exact: true }).click();
  await page.getByText(/断连前有输入未确认/).waitFor();
  await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
  assert.ok(
    (await page.evaluate(() => window.liveFixtureSockets.length)) > before,
  );
  assert.equal(
    await page.evaluate(
      () =>
        window.liveFixtureInputs.filter((s) => s === "-lost-ack-once").length,
    ),
    1,
  );
  await page.waitForFunction(() =>
    document
      .querySelector(".xterm-screen")
      ?.textContent.includes("-lost-ack-once"),
  );
  assert.equal(
    await page.evaluate(
      () => window.originalTerminal === document.querySelector(".xterm"),
    ),
    true,
  );
  assert.equal(
    await page.getByLabel("终端输入", { exact: true }).inputValue(),
    "-lost-ack-once",
  );
  await page.locator(".xterm-helper-textarea").focus();
  await page.keyboard.type("-continued", { delay: 5 });
  await page.waitForFunction(() =>
    document.querySelector(".xterm-screen")?.textContent.includes("-continued"),
  );
  await page.waitForFunction(
    () =>
      Number(document.querySelector(".claude-quality")?.dataset.samples) > 0,
  );
  assert.match(
    await page.locator(".claude-quality").textContent(),
    /延迟 \d+ ms/,
  );
  assert.equal(
    (await page.locator(".claude-quality").getAttribute("data-level")) === "0",
    false,
  );
}
