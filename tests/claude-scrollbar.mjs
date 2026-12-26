import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
fs.mkdirSync("test-results", { recursive: true });
for (const [name, engine, viewport] of [
  ["desktop", chromium, { width: 1440, height: 1000 }],
  ["iphone", webkit, { width: 390, height: 844 }],
]) {
  const browser = await engine.launch();
  let page;
  try {
    page = await browser.newPage({
      viewport,
      serviceWorkers: "block",
      hasTouch: name === "iphone",
    });
    const errors = [],
      inputs = [];
    page.on("pageerror", (e) => errors.push(e.message));
    let transcript = false;
    const extraTurns = [];
    let contextReads = 0;
    let connections = 0,
      socket,
      cursor = 1;
    await page.route("**/portal-api/claude/**", (route) => {
      const p = new URL(route.request().url()).pathname;
      if (p.endsWith("/context")) {
        if (!route.request().url().includes("probe")) contextReads++;
        return route.fulfill({
          json: route.request().url().includes("probe")
            ? { available: transcript }
            : {
                messages: Array.from({ length: 100 }, (_, i) => ({
                  role: i % 2 ? "assistant" : "user",
                  text:
                    i === 1
                      ? "**Formatted**\n\n```js\nlet x = 1;\n```"
                      : "TRANSCRIPT-" + i + " unique saved message",
                })).concat(extraTurns),
              },
        });
      }
      return route.fulfill({
        json: p.endsWith("/status")
          ? {
              auth: { loggedIn: true, method: "claude.ai" },
              active: {
                id: "12345678-1234-1234-1234-123456789abc",
                kind: "session",
              },
            }
          : p.endsWith("/projects")
            ? { projects: [] }
            : { sessions: [], more: false },
      });
    });
    const publish = (data, reset = false) =>
      socket.send(
        JSON.stringify({
          type: "output",
          cursor: cursor++,
          reset,
          data,
          cols: 80,
          rows: 24,
          exited: false,
        }),
      );
    await page.routeWebSocket(
      "**/portal-api/claude/terminals/*/socket*",
      (ws) => {
        connections++;
        socket = ws;
        publish(
          Array.from(
            { length: 180 },
            (_, i) =>
              "HISTORY-" + String(i).padStart(3, "0") + " terminal output",
          ).join("\r\n") + "\r\nLATEST-PROMPT",
          true,
        );
        ws.onMessage((raw) => {
          const m = JSON.parse(raw);
          if (m.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
          else if (m.id) {
            if (m.type === "input") inputs.push(m.data);
            ws.send(JSON.stringify({ type: "ack", id: m.id, ok: true }));
          }
        });
      },
    );
    await page.goto(base + "/claude/");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.getByText("已连接 · 输入将发送到服务器上的 Claude").waitFor();
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("LATEST-PROMPT"),
    );
    await page.evaluate(
      () => (window.scrollTerminal = document.querySelector(".xterm")),
    );
    const track = page.locator(".claude-terminal .scrollbar.vertical"),
      thumb = track.locator(".slider");
    await thumb.waitFor();
    const visible = async () => {
      const style = await track.evaluate((el) => ({
        opacity: getComputedStyle(el).opacity,
        pointer: getComputedStyle(el).pointerEvents,
        width: el.getBoundingClientRect().width,
      }));
      assert.equal(style.opacity, "1");
      assert.equal(style.pointer, "auto");
      assert.equal(style.width, 18);
      const geometry = await page.evaluate(() => ({
        text: document.querySelector(".xterm-screen").getBoundingClientRect()
          .right,
        track: document
          .querySelector(".claude-terminal .scrollbar.vertical")
          .getBoundingClientRect().left,
      }));
      assert.ok(
        geometry.text <= geometry.track + 1,
        `scrollbar must not cover terminal cells: ${JSON.stringify(geometry)}`,
      );
    };
    // xterm's timer normally hides an inactive scrollbar.
    await page.mouse.move(0, 0);
    await page.waitForTimeout(1300);
    await visible();
    async function drag(bottom) {
      await track.scrollIntoViewIfNeeded();
      // A fullscreen class precedes the browser's fullscreen transition and
      // xterm's debounced fit. Never calculate pointer coordinates mid-resize.
      await page.waitForFunction(() => {
        const nodes = [
          ".claude-terminal",
          ".xterm-screen",
          ".scrollbar.vertical",
          ".scrollbar.vertical .slider",
        ];
        const geometry = JSON.stringify(
          nodes.map((selector) => {
            const r = document.querySelector(selector).getBoundingClientRect();
            return [r.x, r.y, r.width, r.height];
          }),
        );
        if (window.scrollGeometry?.value !== geometry)
          window.scrollGeometry = { value: geometry, since: performance.now() };
        return performance.now() - window.scrollGeometry.since > 150;
      });
      await thumb.hover();
      const bar = await track.boundingBox(),
        slider = await thumb.boundingBox();
      await page.mouse.move(
        slider.x + slider.width / 2,
        slider.y + slider.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(
        bar.x + bar.width / 2,
        bottom ? bar.y + bar.height - 2 : bar.y + 2,
        { steps: 10 },
      );
      await page.mouse.up();
    }
    await drag(false);
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("HISTORY-000"),
    );
    publish("\r\nNEW-OUTPUT-WHILE-READING");
    await page.waitForTimeout(100);
    assert.ok(
      (await page.locator(".xterm-rows").textContent()).includes("HISTORY-000"),
      "new output must not pull an older viewport to the bottom",
    );
    await drag(true);
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("NEW-OUTPUT-WHILE-READING"),
    );
    if (name === "iphone") {
      const bar = await track.boundingBox();
      await page.touchscreen.tap(bar.x + bar.width / 2, bar.y + 2);
      await page.waitForFunction(() =>
        document
          .querySelector(".xterm-rows")
          ?.textContent.includes("HISTORY-000"),
      );
      await page.touchscreen.tap(bar.x + bar.width / 2, bar.y + bar.height - 2);
      await page.waitForFunction(() =>
        document
          .querySelector(".xterm-rows")
          ?.textContent.includes("NEW-OUTPUT-WHILE-READING"),
      );
    }
    await page.getByRole("button", { name: "网页全屏", exact: true }).click();
    await page.locator(".is-terminal-fullscreen").waitFor();
    await visible();
    await drag(false);
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("HISTORY-000"),
    );
    await page
      .getByRole("button", { name: "退出网页全屏", exact: true })
      .click();
    await page.getByRole("button", { name: "终端全屏", exact: true }).click();
    await page.locator(".is-terminal-fullscreen").waitFor();
    if (await page.evaluate(() => document.fullscreenEnabled))
      await page.waitForFunction(() =>
        document.fullscreenElement?.classList.contains(
          "is-terminal-fullscreen",
        ),
      );
    await visible();
    await drag(true);
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("NEW-OUTPUT-WHILE-READING"),
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () =>
        document.querySelector(".claude-terminal")?.dataset.terminalTheme ===
          "system" &&
        getComputedStyle(document.querySelector(".claude-terminal"))
          .backgroundColor === "rgb(35, 40, 33)",
    );
    await visible();
    const colors = await thumb.evaluate((el) => ({
      thumb: getComputedStyle(el).backgroundColor,
      track: getComputedStyle(el.parentElement).backgroundColor,
    }));
    assert.notEqual(colors.thumb, colors.track);
    await page.screenshot({
      path: `test-results/claude-scrollbar-${name}.png`,
    });
    assert.equal(connections, 1);
    assert.deepEqual(inputs, []);
    assert.deepEqual(errors, []);
    assert.equal(
      await page.evaluate(
        () => window.scrollTerminal === document.querySelector(".xterm"),
      ),
      true,
    );
    transcript = true;
    await page.reload();
    const rail = page.getByLabel("滚动 Claude 会话上下文");
    await rail.scrollIntoViewIfNeeded();
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("LATEST-PROMPT"),
    );
    const rect = await rail.boundingBox();
    const x = rect.x + rect.width / 2;
    await page.mouse.move(x, rect.y + rect.height - 20);
    await page.mouse.down();
    await page.mouse.move(
      x,
      rect.y + rect.height - 20 - (rect.height - 42) * 0.08,
      { steps: 5 },
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector(".xterm-rows")
          ?.textContent.includes("HISTORY-") &&
        !document
          .querySelector(".xterm-rows")
          ?.textContent.includes("LATEST-PROMPT"),
    );
    assert.equal(await page.locator(".context-reader").count(), 0);
    await page.mouse.move(x, rect.y + 1, { steps: 10 });
    await page.mouse.up();
    const body = page.locator(".context-body");
    const timeline = page.locator(".claude-timeline");
    await body
      .getByText("TRANSCRIPT-0 unique saved message", { exact: true })
      .waitFor();
    assert.equal(await timeline.evaluate((el) => el.scrollTop), 0);
    assert.equal(
      await body.locator("pre code").first().textContent(),
      "let x = 1;\n",
    );
    const translations = [];
    await page.route("**/portal-api/generate", (route) => {
      translations.push(route.request().postDataJSON());
      return route.fulfill({ json: { text: "已格式化" } });
    });
    const word = body.locator("strong").first();
    const selectionColor = (el) =>
      getComputedStyle(el, "::selection").backgroundColor;
    const amber = "rgb(131, 88, 30)";
    assert.equal(await word.evaluate(selectionColor), amber);
    assert.equal(
      await body.locator("pre code").first().evaluate(selectionColor),
      amber,
    );
    await word.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    await word.click({ button: "right" });
    assert.equal(
      await page.evaluate(() => window.getSelection().toString()),
      "Formatted",
    );
    assert.equal(await word.evaluate(selectionColor), amber);
    await page
      .locator(".claude-copy-menu")
      .getByRole("button", { name: "AI 翻译", exact: true })
      .click({ timeout: 5000 });
    await page.getByText("已格式化", { exact: true }).waitFor();
    assert.deepEqual(translations, [
      { mode: "translate", targetLanguage: "auto", prompt: "Formatted" },
    ]);
    await page.getByLabel("关闭翻译").click();
    assert.equal(await timeline.evaluate((el) => el.scrollTop), 0);
    publish("\r\n\x1b[31mLIVE-DURING-READ\x1b[0m");
    await page.waitForTimeout(140);
    assert.equal(await timeline.evaluate((el) => el.scrollTop), 0);
    assert.equal(await page.locator(".context-reader").count(), 0);
    assert.equal(await page.locator(".xterm[inert]").count(), 0);
    await page.mouse.click(x, rect.y + rect.height / 2);
    await page.waitForFunction(
      () => document.querySelector(".claude-timeline")?.scrollTop > 100,
    );
    // A wheel step across the join must show both sources in the same viewport.
    await timeline.evaluate((el) => {
      el.scrollTop = el.querySelector(".context-body").offsetHeight;
    });
    await page.waitForFunction(() =>
      document.querySelector(".xterm-rows").textContent.includes("HISTORY-000"),
    );
    const area = await timeline.boundingBox();
    await page.mouse.move(area.x + 30, area.y + area.height / 2);
    await page.mouse.wheel(0, -84);
    await page.waitForFunction(
      () =>
        document.querySelector(".context-body").getBoundingClientRect().bottom >
        document.querySelector(".claude-timeline").getBoundingClientRect().top +
          5,
      null,
      { timeout: 4000 },
    );
    const edge = await body.boundingBox();
    const live = await page.locator(".xterm-screen").boundingBox();
    assert.ok(
      Math.abs(edge.y + edge.height - live.y) < 2,
      "no overlap or gap between history and terminal",
    );
    assert.ok(live.y > area.y && live.y < area.y + area.height);
    await page.screenshot({
      path: `test-results/claude-continuous-${name}.png`,
    });
    await page.mouse.wheel(0, 170);
    await page.waitForFunction(
      () =>
        document.querySelector(".claude-timeline").scrollTop >
        document.querySelector(".context-body").offsetHeight,
    );
    await page.getByRole("button", { name: "回到实时终端" }).click();
    await page.waitForFunction(() =>
      document
        .querySelector(".xterm-rows")
        ?.textContent.includes("LIVE-DURING-READ"),
    );
    assert.ok(
      await timeline.evaluate(
        (el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 1,
      ),
    );
    assert.equal(connections, 2);
    assert.deepEqual(inputs, []);
    assert.deepEqual(errors, []);
    // Claude's full-screen TUI enables mouse reporting. Exercise both a
    // restored screen and SGR mouse reports from a running process.
    publish(
      "\x1b[?1049h\x1b[?1003h\x1b[2J\x1b[HTranslate me\r\nprivate next line",
    );
    const first = page.locator(".xterm-rows > div").first();
    await first.filter({ hasText: "Translate me" }).waitFor();
    await page.locator(".xterm.enable-mouse-events").waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector(".claude-timeline");
      return el.scrollHeight - el.clientHeight - el.scrollTop <= 1;
    });
    const translate = page.locator(".claude-copy-menu").getByRole("button", {
      name: "AI 翻译",
      exact: true,
    });
    for (const sgr of [false, true]) {
      if (sgr) {
        publish("\x1b[?1006h\x1b[2;1HSGR active");
        await page.waitForFunction(() =>
          document
            .querySelector(".xterm-rows")
            .textContent.includes("SGR active"),
        );
      }
      const row = await first.boundingBox();
      const y = row.y + row.height / 2;
      await page.mouse.move(row.x + 1, y);
      await page.mouse.down();
      if (sgr) {
        publish("\x1b[H\x1b[32mTranslate me\x1b[0m\r\nredrawn");
        await page.waitForFunction(() =>
          document.querySelector(".xterm-rows").textContent.includes("redrawn"),
        );
      }
      await page.mouse.move(row.x + 178, y, { steps: 8 });
      await page.mouse.up();
      const highlight = page.locator(".xterm-selection > div").first();
      await highlight.waitFor({ timeout: 5000 });
      const liveColor = (el) => getComputedStyle(el).backgroundColor;
      assert.equal(await highlight.evaluate(liveColor), amber);
      await page.mouse.move(row.x + 50, y, { steps: 4 });
      await page.mouse.click(row.x + 50, y, { button: "right" });
      await translate.waitFor();
      assert.ok(
        await highlight.isVisible(),
        "keep selected text highlighted while the menu is open",
      );
      assert.equal(await highlight.evaluate(liveColor), amber);
      assert.equal(
        await translate.isEnabled(),
        true,
        "mouse tracking must not steal drag selection",
      );
      assert.equal(translations.length, sgr ? 2 : 1);
      await translate.click();
      await page.getByText("已格式化", { exact: true }).waitFor();
      assert.deepEqual(translations.at(-1), {
        mode: "translate",
        targetLanguage: "auto",
        prompt: "Translate me",
      });
      await page.getByLabel("关闭翻译").click();
      assert.deepEqual(
        inputs.filter((s) => !s.startsWith("\x1b[<35;")),
        [],
        "selection and right click must stay local",
      );
    }
    const row = await first.boundingBox();
    await page.mouse.click(row.x + 60, row.y + row.height / 2);
    await page.mouse.click(row.x + 60, row.y + row.height / 2, {
      button: "right",
    });
    await translate.waitFor();
    assert.equal(
      await translate.isDisabled(),
      true,
      "a click must clear the last selection",
    );
    assert.deepEqual(
      inputs.filter((s) => !s.startsWith("\x1b[<35;")).map((s) => s.slice(-1)),
      ["M", "m"],
      "ordinary clicks still reach Claude exactly once",
    );
    assert.equal(translations.length, 3);
    await page.getByLabel("关闭复制菜单").click();
    const inputCount = inputs.length;
    const frame = (...lines) =>
      publish("\x1b[?1003l\x1b[2J\x1b[H" + lines.join("\r\n"));
    const opening = "Streaming introduction in the first row";
    const middle = "Still streaming the middle paragraph";
    const last = "Another part of the live response";
    const readsBefore = contextReads;
    frame(opening, middle, last, "working...");
    // On narrow screens the opening sentence spans multiple terminal rows.
    await page.locator(".xterm-rows").filter({ hasText: opening }).waitFor();
    await timeline.evaluate((el) => {
      el.scrollTop = 174;
    });
    await page.waitForFunction(
      () => document.querySelector(".context-rail").value < 1000,
    );
    const anchor = await timeline.evaluate((el) => el.scrollTop);
    extraTurns.push({
      role: "user",
      text: "Saved while reading earlier turns",
    });
    // A full-screen repaint discards rows before Claude saves its reply.
    frame(middle, last, "Streaming another line", "working...");
    // The renderer can pause when off screen. The parser still receives data.
    await body.getByText(opening, { exact: false }).waitFor({ timeout: 3500 });
    await body
      .getByText(extraTurns[0].text, { exact: true })
      .waitFor({ timeout: 6500 });
    assert.equal(await timeline.evaluate((el) => el.scrollTop), anchor);
    assert.ok(contextReads > readsBefore);
    // An unchanged status repaint must not produce extra scrollback.
    for (let i = 0; i < 12; i++)
      frame(middle, last, "Streaming another line", "status " + i);
    assert.equal((await body.textContent()).split(opening).length, 2);
    assert.ok(!(await body.textContent()).includes("working..."));
    assert.ok(contextReads <= readsBefore + 2);
    await timeline.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.waitForFunction(
      () => document.querySelector(".context-rail").value === "0",
    );
    extraTurns.push({
      role: "assistant",
      text: opening + "\n" + middle + "\n" + last,
    });
    frame("Finishing the response");
    await body
      .locator("article")
      .filter({ hasText: last })
      .waitFor({ timeout: 6500 });
    assert.equal((await body.textContent()).split(opening).length, 2);
    assert.equal(await timeline.evaluate((el) => el.scrollTop), 0);
    await page.getByRole("button", { name: "回到实时终端" }).click();
    await page.waitForFunction(
      () => document.querySelector(".context-rail").value === "1000",
    );
    await first
      .filter({ hasText: "Finishing the response" })
      .waitFor({ timeout: 3500 });
    assert.equal(connections, 2);
    assert.equal(inputs.length, inputCount);
    console.log(
      "PASS " +
        name +
        " streamed scrollback before save, stable reading position and saved handoff",
    );
    assert.deepEqual(errors, []);
    console.log(
      "PASS " +
        name +
        " Claude mouse tracking, right-click selection and AI translation",
    );
    console.log(
      "PASS " + name + " saved conversation scrub and return to live",
    );
    console.log(
      "PASS " +
        name +
        ": persistent 18px native scrollbar, drag history/latest, preserve viewport during output, web/native fullscreen, theme, same terminal/socket and no unintended input",
    );
  } catch (error) {
    if (page) {
      await page.screenshot({
        path: `test-results/claude-scrollbar-${name}-failure.png`,
      });
      console.error(
        await page.evaluate(() => ({
          fullscreen: !!document.fullscreenElement,
          viewport: [innerWidth, innerHeight],
          geometry: window.scrollGeometry,
          visibleRows: document.querySelector(".xterm-rows")?.textContent,
        })),
      );
    }
    throw error;
  } finally {
    await browser.close();
  }
}
