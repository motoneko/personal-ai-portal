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
      viewport: { width: 1920, height: 1000 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const matrix = String.raw`\begin{pmatrix}a_{11}&a_{12}\\a_{21}&a_{22}\end{pmatrix}`;
    const notes = [
      {
        path: "vllm-learning/tensor.md",
        title: "张量",
        updated: 1700000000,
        content:
          "# 张量\n\n这是 tensor 的维度说明：$d_h = d / n_h$。\n\n$$X \\in \\mathbb{R}^{L \\times d}$$\n\n```python\nx = q @ k.T\n```" +
          "\n\n$$" +
          matrix +
          "$$",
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
    assert(
      Math.abs(readerBox.width - 1080) < 2,
      "original desktop reader width must stay 1080px",
    );
    assert(
      Math.abs(
        (await page.locator(".notes-directory").boundingBox()).width - 280,
      ) < 2,
    );
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole("button", { name: "展开聊天", exact: true }).waitFor();
    const beforeOpen = (await page.locator(".note-reader").boundingBox()).width;
    assert(
      Math.abs(beforeOpen - 1080) < 2,
      "1440px viewport must retain original reader width",
    );
    await page.getByRole("button", { name: "展开聊天", exact: true }).click();
    assert.equal(
      (await page.locator(".note-reader").boundingBox()).width,
      beforeOpen,
    );
    await page.setViewportSize({ width: 1920, height: 1000 });
    await page.getByRole("button", { name: "收起聊天", exact: true }).waitFor();
    const math = page.locator(".reader-surface .note-math-display");
    await math
      .first()
      .locator(".katex-html")
      .evaluate((el) => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let text;
        while ((text = walker.nextNode()) && !text.textContent.trim()) {}
        const r = document.createRange();
        r.setStart(text, 0);
        r.setEnd(text, 1);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        document.dispatchEvent(new Event("selectionchange"));
      });
    await page.waitForFunction(
      () =>
        document.querySelector(".note-chat-selection annotation")
          ?.textContent === String.raw`X \in \mathbb{R}^{L \times d}`,
    );
    assert(await page.locator(".note-chat-selection .katex-html").isVisible());
    await page.evaluate(() => window.getSelection().removeAllRanges());
    await math.last().click();
    assert.equal(
      await page.locator(".note-chat-selection annotation").textContent(),
      matrix,
    );
    await page.locator(".reader-surface .note-math").first().focus();
    await page.keyboard.press("Enter");
    assert.equal(
      await page.locator(".note-chat-selection annotation").textContent(),
      "d_h = d / n_h",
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
    await page.locator(".note-chat-selection .katex-html").waitFor();
    assert(
      (
        await page.locator(".note-chat-selection blockquote").innerText()
      ).includes("tensor"),
    );
    await page.locator("#note-chat-question").fill("解释维度");
    await page.getByRole("button", { name: "发送问题", exact: true }).click();
    await chat.getByRole("heading", { name: "维度解释" }).waitFor();
    assert.equal(calls[0].notePath, notes[0].path);
    assert(calls[0].noteSelection.includes("tensor"));
    assert(
      calls[0].noteSelection.includes("$d_h = d / n_h$"),
      "selected inline TeX must reach the model request",
    );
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
    assert(
      Math.abs(
        (await page.locator(".note-reader").boundingBox()).width - 1384,
      ) < 2,
      "reader mode must retain original full width",
    );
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
    await page.setViewportSize({ width: 2560, height: 1200 });
    await page.getByRole("button", { name: "显示设置", exact: true }).click();
    const widthInput = page.locator("#reader-width");
    assert.equal(await widthInput.getAttribute("max"), null);
    await widthInput.fill("2000");
    await widthInput.press("Enter");
    assert.equal(await widthInput.inputValue(), "2000");
    assert(
      Math.abs(
        (await page.locator(".reader-surface").boundingBox()).width - 2000,
      ) < 2,
      "custom reading width above 1320 must actually apply",
    );
    const unlimited = page.getByRole("switch", { name: "不限制正文宽度" });
    await unlimited.click();
    assert(await widthInput.isDisabled());
    assert.equal(
      await page
        .locator(".reader-surface")
        .evaluate((el) => getComputedStyle(el).maxWidth),
      "none",
    );
    assert((await page.locator(".reader-surface").boundingBox()).width > 2000);
    await page.reload();
    await page.getByRole("button", { name: "显示设置", exact: true }).click();
    assert.equal(await unlimited.getAttribute("aria-checked"), "true");
    assert.equal(await widthInput.inputValue(), "2000");
    await unlimited.click();
    assert.equal(await widthInput.inputValue(), "2000");
    await unlimited.click();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      "unlimited reading width must still fit mobile",
    );
    await page.getByRole("button", { name: "恢复默认", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector("#reader-width").value === "1040",
    );
    assert.equal(await widthInput.inputValue(), "1040");
    assert.equal(await unlimited.getAttribute("aria-checked"), "false");
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${engine.name()}: original and unlimited reader widths, LaTeX selection, note context, Markdown/math/code, thread isolation, cancellation and mobile`,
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
