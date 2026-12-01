import { chromium, webkit, devices } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
await mkdir("test-results", { recursive: true });
for (const engine of (process.env.THEME_ENGINES || "chromium,webkit").split(
  ",",
)) {
  const browser = await { chromium, webkit }[engine].launch({
    headless: true,
    ...(engine === "chromium"
      ? {
          executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
          args: ["--no-sandbox"],
        }
      : {}),
  });
  try {
    const context = await browser.newContext({
      ...(engine === "webkit"
        ? devices["iPhone 13"]
        : { viewport: { width: 1440, height: 1000 } }),
      colorScheme: "dark",
      serviceWorkers: "block",
    });
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const resolved = (p, value) =>
      p.waitForFunction(
        (v) => document.documentElement.dataset.portalTheme === v,
        value,
      );
    async function choose(p, value) {
      await p.getByRole("button", { name: "外观设置", exact: true }).click();
      const dialog = p.getByRole("dialog", { name: "外观设置" });
      await dialog.getByRole("combobox", { name: "外观模式" }).click();
      await p.getByRole("option", { name: value, exact: true }).click();
      await dialog.getByRole("button", { name: "完成", exact: true }).click();
    }
    await page.goto(base + "/notes/");
    await page.locator("#password").waitFor();
    await resolved(page, "dark");
    assert.doesNotMatch(
      await page.locator("body").innerText(),
      /Obsidian|Codex|量化/,
    );
    assert.equal(
      await page.locator('meta[name="theme-color"]').getAttribute("content"),
      "#232821",
    );
    assert.equal(
      await page
        .locator("html")
        .evaluate((el) => getComputedStyle(el).colorScheme),
      "dark",
    );
    assert.equal(
      await page
        .locator(".login-card")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(35, 40, 33)",
    );
    await page.emulateMedia({ colorScheme: "light" });
    await resolved(page, "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await resolved(page, "dark");
    await choose(page, "浅色模式");
    await resolved(page, "light");
    await page.emulateMedia({ colorScheme: "light" });
    await page.emulateMedia({ colorScheme: "dark" });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.portalTheme),
      "light",
    );
    await page.reload();
    await resolved(page, "light");
    await choose(page, "跟随系统");
    await resolved(page, "dark");
    await page
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await page.locator("#login-form button").click();
    await page.locator(".island-header").waitFor();
    await page.goto(base + "/");
    await page.locator(".destination-card").first().waitFor();
    await resolved(page, "dark");
    assert.equal(
      await page
        .locator(".island-background")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(35, 40, 33)",
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    if (engine === "chromium") {
      const badge = page.locator('.header-actions [class*="animal-tag-"]');
      assert.equal(
        await badge.evaluate((el) => getComputedStyle(el).backgroundColor),
        "rgb(51, 76, 64)",
      );
    }
    await page.screenshot({
      path: `test-results/theme-${engine}-dark.png`,
      fullPage: true,
      animations: "disabled",
    });
    const second = await context.newPage();
    await second.goto(base + "/tools/");
    await second.locator("#json-input").waitFor();
    await resolved(second, "dark");
    await choose(page, "浅色模式");
    await resolved(second, "light");
    await choose(page, "深色模式");
    await resolved(second, "dark");
    await second.close();
    const note = {
      path: "vllm-learning/theme.md",
      title: "主题测试",
      content:
        "# 张量\n\n$X \\in \\mathbb{R}^{L \\times d}$\n\n```python\nprint('hello')\n```",
      updated: 1,
    };
    await page.route("**/portal-api/notes*", (route) =>
      route.fulfill({
        json: new URL(route.request().url()).searchParams.has("path")
          ? note
          : { state: "ready", notes: [note] },
      }),
    );
    await page.goto(base + "/notes/?note=" + encodeURIComponent(note.path));
    await page.locator(".katex").first().waitFor();
    await page.locator("pre code").waitFor();
    assert.equal(
      await page
        .locator(".reader-surface")
        .evaluate((el) => getComputedStyle(el).color),
      "rgb(238, 232, 217)",
    );
    await page.screenshot({
      path: `test-results/theme-${engine}-notes.png`,
      fullPage: true,
      animations: "disabled",
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
      false,
    );
    async function boardAPI(path, method = "GET", data) {
      const response = await context.request.fetch(
        base + "/portal-api/boards/" + path,
        {
          method,
          data,
          headers: { Origin: base, "Content-Type": "application/json" },
        },
      );
      assert.ok(response.ok(), `board API ${response.status()}`);
      return response.json();
    }
    const project = await boardAPI("projects", "POST", {
      title: "外观回归 " + engine,
    });
    try {
      const board = await boardAPI(`projects/${project.id}/boards`, "POST", {
        title: "夜色画布",
      });
      await page.goto(base + "/draw/");
      const frame = page.frameLocator('iframe[title="协作白板工作区"]');
      await frame
        .locator(".project-entry")
        .filter({ hasText: project.title })
        .click();
      await frame
        .locator(".board-open")
        .filter({ hasText: "夜色画布" })
        .click();
      await frame.locator(".excalidraw.theme--dark").waitFor();
      const before = await boardAPI(`boards/${board.id}`);
      await choose(page, "浅色模式");
      await frame.locator(".excalidraw:not(.theme--dark)").waitFor();
      await choose(page, "深色模式");
      await frame.locator(".excalidraw.theme--dark").waitFor();
      assert.equal(
        (await boardAPI(`boards/${board.id}`)).revision,
        before.revision,
        "appearance must not mutate shared drawings",
      );
    } finally {
      await page.goto(base + "/");
      await boardAPI(`projects/${project.id}`, "DELETE");
    }
    const blocked = await browser.newContext({
      colorScheme: "dark",
      serviceWorkers: "block",
    });
    await blocked.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw Error("blocked");
        },
      });
    });
    const temporary = await blocked.newPage();
    await temporary.goto(base + "/portal-login/");
    await temporary.locator("#password").waitFor();
    await resolved(temporary, "dark");
    await choose(temporary, "浅色模式");
    await resolved(temporary, "light");
    await blocked.close();
    assert.deepEqual(errors, []);
    console.log(
      `PASS ${engine}: system/live appearance, override, persistence, cross-tab, login privacy, notes, shared canvas theme without writes and mobile layout`,
    );
  } finally {
    await browser.close();
  }
}
