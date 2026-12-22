import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const diagramSource = "flowchart LR\n  A[输入] --> B[输出]";
const diagramFence = "```mermaid\n" + diagramSource + "\n```";

async function checkWorkspace(page, chat, calls, engine) {
  const callCount = calls.length;
  const control = (name) => chat.getByRole("button", { name, exact: true });
  const field = chat.locator("#note-chat-question");
  const figure = page.locator(".reader-surface figure.note-diagram").first();
  const preview = chat.locator(".note-chat-selection");
  const marker = chat.locator(".note-chat-markers button");
  assert.equal(
    await control("对话列表").getAttribute("aria-expanded"),
    "false",
  );
  assert.equal(await chat.locator(".note-chat-thread").count(), 0);
  await field.fill("保留草稿");
  await control("收起聊天").click();
  await figure.locator("img").click();
  await preview.locator("figure img").waitFor();
  assert.equal(await field.inputValue(), "保留草稿");
  await control("新对话").click();
  assert.equal(await field.inputValue(), "");
  assert.equal(await marker.count(), 0);
  assert.equal(await preview.count(), 0);
  await figure.getByRole("button", { name: "查看源码" }).click();
  await figure.getByRole("button", { name: "引用图表" }).press("Enter");
  await preview.locator("figure img").waitFor();
  // A selection ending inside a diagram includes the complete source once.
  await figure.evaluate((el) => {
    const range = document.createRange();
    range.setStartBefore(el.previousElementSibling);
    range.setEnd(el.querySelector("code").firstChild, 3);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  await preview.locator(".katex").waitFor();
  await preview.locator("figure img").waitFor();
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.equal(calls.length, callCount);
  const submit = async (prompt, n) => {
    await field.fill(prompt);
    await control("发送问题").click();
    await chat
      .locator(".note-chat-message.assistant")
      .nth(n - 1)
      .waitFor();
    assert.equal(await marker.count(), n);
  };
  await submit("图中 $x_i$ 是什么？", 1);
  const sent = calls.at(-1);
  assert.deepEqual(sent.history, []);
  assert(sent.noteSelection.includes("$V$"));
  assert.equal(sent.noteSelection.split(diagramFence).length, 2);
  assert(!/查看图表|引用图表|data:image|复制代码/.test(sent.noteSelection));
  await chat.locator(".note-chat-message.user .katex").waitFor();
  const answer = chat.locator(".note-chat-message.assistant").first();
  await answer.locator(".note-math-display .katex").waitFor();
  await answer.locator("figure img").waitFor();
  await chat.locator(".note-chat-quote summary").click();
  await chat.locator(".note-chat-quote img").waitFor();
  await chat.locator(".note-chat-quote .katex").waitFor();
  await chat.locator(".note-chat-quote summary").click();
  await submit("第二个问题", 2);
  assert.equal(calls.at(-1).history.length, 2);
  assert.deepEqual(Object.keys(calls.at(-1).history[0]).sort(), [
    "content",
    "role",
  ]);
  await submit("第三个问题", 3);
  await marker.nth(1).hover();
  assert.match(
    await chat.locator(".note-chat-tooltip").textContent(),
    /第二个问题/,
  );
  await marker.first().click();
  await page.waitForFunction(
    () => document.querySelector(".note-chat-log").scrollTop === 0,
  );
  await marker.nth(1).press("Enter");
  await page.waitForFunction(() => {
    const root = document.querySelector(".note-chat-log");
    // Sample after the last smooth-scroll frame, including the final pixel.
    return root.scrollTop === root.querySelectorAll(".user")[1].offsetTop;
  });
  await chat
    .locator('.note-chat-markers button:nth-child(2)[aria-current="location"]')
    .waitFor();
  const position = await chat
    .locator(".note-chat-log")
    .evaluate((el) => el.scrollTop);
  await control("窗口布局").click();
  await control("窗口布局").click();
  assert.equal(
    await chat.locator(".note-chat-log").evaluate((el) => el.scrollTop),
    position,
  );
  await chat.locator(".note-chat-log").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await chat
    .locator(".note-chat-markers button:last-child[aria-current]")
    .waitFor();
  await control("对话列表").click();
  assert.equal(await chat.locator(".note-chat-thread").count(), 2);
  await chat
    .locator(".note-chat-thread")
    .filter({ hasText: "这篇说什么" })
    .click();
  assert.equal(await field.inputValue(), "保留草稿");
  await preview.locator("figure img").waitFor();
  assert.equal(await marker.count(), 1);
  await control("对话列表").click();
  await chat.locator(".note-chat-thread").filter({ hasText: "图中" }).click();
  assert.equal(await marker.count(), 3);
  await field.fill("移动时保持输入");
  const drag = async (locator, dx, dy) => {
    const rect = await locator.boundingBox();
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };
  await page
    .locator(".notes-workspace")
    .evaluate((el) => el.scrollIntoView({ behavior: "instant" }));
  const initial = await chat.boundingBox();
  assert(initial.width > 340);
  await drag(chat.locator(".note-chat-heading h2"), -500, 55);
  await page.locator(".note-chat-rail.floating").waitFor();
  const floating = await chat.boundingBox();
  assert(Math.abs(floating.x - initial.x + 500) < 2);
  await drag(page.locator('.note-chat-handle[data-edge="se"]'), 100, -80);
  const resized = await chat.boundingBox();
  assert(Math.abs(resized.width - floating.width - 100) < 2);
  assert(Math.abs(resized.height - floating.height + 80) < 2);
  assert.equal(await field.inputValue(), "移动时保持输入");
  await marker.nth(1).hover();
  await page.screenshot({
    path: "test-results/notes-chat-" + engine + "-floating.png",
  });
  const place = async (name) => {
    await control("窗口布局").click();
    await control(name).click();
  };
  const reader = page.locator(".note-reader");
  await place("左侧嵌入");
  const left = await chat.boundingBox();
  assert(left.x + left.width <= (await reader.boundingBox()).x);
  await drag(page.locator('.note-chat-handle[data-edge="e"]'), 80, 0);
  assert(Math.abs((await chat.boundingBox()).width - left.width - 80) < 2);
  await place("右侧嵌入");
  const right = await reader.boundingBox();
  assert(right.x + right.width <= (await chat.boundingBox()).x);
  const stored = await page.evaluate(() =>
    localStorage.getItem("portal.notes.chat.layout.v1"),
  );
  assert.equal(JSON.parse(stored).mode, "right");
  assert(!stored.includes("移动时保持输入"));
  await page.reload();
  await page.locator('.notes-workspace[data-chat-dock="right"]').waitFor();
  assert(Math.abs((await chat.boundingBox()).width - left.width - 80) < 2);
  assert.equal(await marker.count(), 0);
  assert.equal(await field.inputValue(), "");
  await place("恢复默认布局");
  assert(Math.abs((await chat.boundingBox()).width - initial.width) < 2);
}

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
        content: "# 第二篇\n\n不同的上下文。$V$\n\n" + diagramFence,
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
                text: calls.at(-1).prompt.startsWith("图中")
                  ? "$$x_i^2$$\n\n" + diagramFence
                  : "## 维度解释\n\n$L$ 是序列长度。\n\n```python\nx.shape\n```\n<script>window.CHAT_XSS=true</script>",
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
    await checkWorkspace(page, chat, calls, engine.name());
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
      `PASS ${engine.name()}: original and unlimited reader widths, LaTeX selection, note context, Markdown/math/code, thread isolation, cancellation, mobile, draggable panels, prompt markers and Mermaid quotes`,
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
