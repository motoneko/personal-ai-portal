import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch({
    headless: true,
    args: engine === chromium ? ["--no-sandbox"] : [],
  });
  try {
    const page = await browser.newPage({
      serviceWorkers: "block",
      viewport: { width: 1440, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const notes = [
      {
        path: "vllm-learning/tensor.md",
        title: "张量",
        updated: 1700000000,
        content:
          "# 张量\n\n这是 tensor 的维度说明。\n\n$$X \\in \\mathbb{R}^{L \\times d}$$\n\n```python\nx = q @ k.T\n```",
      },
      {
        path: "vllm-learning/second.md",
        title: "第二篇",
        updated: 1700000000,
        content: "# 第二篇\n\n不同的上下文。",
      },
    ];
    await page.route("**/portal-api/notes**", (r) => {
      const p = new URL(r.request().url()).searchParams.get("path");
      return r.fulfill({
        json: p
          ? notes.find((n) => n.path === p)
          : { state: "available", notes },
      });
    });
    let calls = [],
      failure = false,
      hold = false,
      release;
    await page.route("**/portal-api/generate", async (r) => {
      calls.push(r.request().postDataJSON());
      if (hold)
        await new Promise((resolve) => {
          release = resolve;
        });
      try {
        await r.fulfill({
          status: failure ? 502 : 200,
          json: failure
            ? { error: "上游暂不可用" }
            : {
                text: "## 维度解释\n\n$L$ 是序列长度。\n\n```python\nx.shape\n```\n<script>window.CHAT_XSS=true</script>",
              },
        });
      } catch {}
    });
    await page.goto(base + "/notes/");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.locator("#login-form").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "张量", exact: true }).click();
    const chat = page.locator(".note-chat");
    await chat.waitFor();
    assert.equal(calls.length, 0, "opening note must not send to AI");
    fs.mkdirSync("test-results", { recursive: true });
    await page.screenshot({
      path: `test-results/notes-chat-${engine.name()}-desktop.png`,
    });
    const readerBox = await page.locator(".note-reader").boundingBox(),
      chatBox = await chat.boundingBox();
    assert(
      chatBox.x >= readerBox.x + readerBox.width,
      "chat is not on the right",
    );
    await page
      .locator(".reader-surface .markdown-note p")
      .first()
      .evaluate((el) => {
        const s = window.getSelection(),
          r = document.createRange();
        r.selectNodeContents(el);
        s.removeAllRanges();
        s.addRange(r);
        document.dispatchEvent(new Event("selectionchange"));
      });
    await page.locator(".note-chat-selection").waitFor();
    await page.locator("#note-chat-question").fill("解释维度");
    await page.getByRole("button", { name: "发送问题", exact: true }).click();
    await chat.getByRole("heading", { name: "维度解释" }).waitFor();
    assert.equal(calls[0].notePath, notes[0].path);
    assert(calls[0].noteSelection.includes("tensor"));
    assert.equal(calls[0].mode, "notes");
    assert.equal(await chat.locator(".katex").count(), 1);
    assert.equal(await chat.locator("pre code").count(), 1);
    assert(!(await page.evaluate(() => window.CHAT_XSS)));
    await page.getByRole("button", { name: "第二篇", exact: true }).click();
    await chat
      .locator(".note-chat-context")
      .getByText("第二篇", { exact: true })
      .waitFor();
    assert.equal(await chat.locator(".note-chat-message").count(), 0);
    await page.locator("#note-chat-question").fill("这篇说什么");
    await page.getByRole("button", { name: "发送问题", exact: true }).click();
    await chat.getByRole("heading", { name: "维度解释" }).waitFor();
    assert.equal(calls[1].notePath, notes[1].path);
    assert.equal(calls[1].history.length, 0);
    assert.equal(calls[1].noteSelection, "");
    await page.getByRole("button", { name: "张量", exact: true }).click();
    await chat.getByRole("heading", { name: "维度解释" }).waitFor();
    failure = true;
    await page.locator("#note-chat-question").fill("重试问题");
    await page.getByRole("button", { name: "发送问题", exact: true }).click();
    await chat.getByRole("alert").waitFor();
    assert.equal(
      await page.locator("#note-chat-question").inputValue(),
      "重试问题",
    );
    assert.equal(await chat.locator(".note-chat-message").count(), 2);
    failure = false;
    hold = true;
    await page.getByRole("button", { name: "发送问题", exact: true }).click();
    await page.getByRole("button", { name: "停止生成", exact: true }).waitFor();
    await page.getByRole("button", { name: "第二篇", exact: true }).click();
    await chat
      .locator(".note-chat-context")
      .getByText("第二篇", { exact: true })
      .waitFor();
    release();
    hold = false;
    assert.equal(
      await chat.locator(".note-chat-message").count(),
      2,
      "late answer leaked into new note",
    );
    await page
      .getByRole("button", { name: "进入阅读模式", exact: true })
      .click();
    assert(await chat.isVisible());
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "展开聊天", exact: true }).waitFor();
    assert(
      !(await page.locator("#note-chat-question").isVisible()),
      "compact transition must collapse chat",
    );
    assert(
      (await chat.boundingBox()).height < 140,
      "collapsed mobile panel must not cover the reader",
    );
    await page
      .getByRole("button", { name: "退出阅读模式", exact: true })
      .click();
    await page
      .getByRole("button", { name: "进入阅读模式", exact: true })
      .click();
    await page.getByRole("button", { name: "展开聊天", exact: true }).click();
    assert(await page.locator("#note-chat-question").isVisible());
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      "mobile overflow",
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () =>
        getComputedStyle(document.querySelector(".note-chat"))
          .backgroundColor === "rgb(35, 40, 33)",
    );
    fs.mkdirSync("test-results", { recursive: true });
    await page.screenshot({
      path: `test-results/notes-chat-${engine.name()}-mobile.png`,
    });
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${engine.name()}: note context, selection, Markdown/math/code, thread isolation, errors, cancellation, reading mode and mobile`,
    );
  } catch (error) {
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (const p of pages) {
      console.error((await p.locator("body").innerText()).slice(0, 2500));
    }
    throw error;
  } finally {
    await browser.close();
  }
}
