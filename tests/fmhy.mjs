import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
fs.mkdirSync("test-results", { recursive: true });
for (const [name, engine, viewport] of [
  ["desktop", chromium, { width: 1440, height: 1100 }],
  ["iphone", webkit, { width: 390, height: 844 }],
]) {
  const browser = await engine.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport,
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/fmhy/");
    await page
      .locator("#password")
      .fill(
        process.env.PORTAL_TEST_PASSWORD ||
          "preview-only-password-not-for-production",
      );
    await page.locator("#login-form button").click();
    await page.locator(".fmhy-library").waitFor();
    const favorites = new Set();
    let refreshing = false;
    const entries = Array.from({ length: 38 }, (_, i) => ({
      id: String(i),
      title: i === 0 ? "Python Notebook" : `Resource ${i}`,
      url: `https://example.com/${i}`,
      description: "A useful resource for learning and building.",
      category: "developer-tools",
      section: "Development / Learning",
      starred: i % 2 === 0,
      links: [{ name: "GitHub", url: "https://github.com/fmhy/FMHY" }],
    }));
    await page.route("**/portal-api/fmhy**", async (route) => {
      const u = new URL(route.request().url());
      if (u.pathname.endsWith("/favorite")) {
        const b = route.request().postDataJSON();
        b.favorite ? favorites.add(b.id) : favorites.delete(b.id);
        return route.fulfill({ json: { ok: true } });
      }
      if (u.pathname.endsWith("/refresh")) {
        refreshing = true;
        return route.fulfill({ status: 202, json: { ok: true } });
      }
      let items = entries.filter(
        (e) =>
          (!u.searchParams.get("q") ||
            e.title
              .toLowerCase()
              .includes(u.searchParams.get("q").toLowerCase())) &&
          (u.searchParams.get("starred") !== "1" || e.starred) &&
          (u.searchParams.get("favorites") !== "1" || favorites.has(e.id)),
      );
      const p = Number(u.searchParams.get("page") || 1),
        busy = refreshing;
      refreshing = false;
      await route.fulfill({
        json: {
          items: items
            .slice((p - 1) * 36, p * 36)
            .map((e) => ({ ...e, favorite: favorites.has(e.id) })),
          total: items.length,
          page: p,
          pageSize: 36,
          categories: [{ id: "developer-tools", name: "开发工具", count: 38 }],
          sections: ["Development / Learning"],
          commit: "a".repeat(40),
          updated: "2026-12-08T00:00:00Z",
          refreshing: busy,
          retryAfter: 0,
          error: "",
          favoriteCount: favorites.size,
        },
      });
    });
    await page.goto(base + "/fmhy/");
    await page.getByRole("link", { name: "Python Notebook" }).waitFor();
    assert.equal(await page.locator(".fmhy-resource").count(), 36);
    if (name === "iphone") {
      await page
        .getByRole("combobox", { name: "资源分类", exact: true })
        .click();
      await page
        .getByRole("option", { name: "开发工具 · 38", exact: true })
        .click();
    } else {
      await page
        .getByRole("button", { name: "开发工具 · 38", exact: true })
        .click();
    }
    await page.getByRole("combobox", { name: "细分主题", exact: true }).click();
    await page
      .getByRole("option", { name: "Development / Learning", exact: true })
      .click();
    await page.getByRole("button", { name: "☆ 社区星标", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".fmhy-resource").length === 19,
    );
    await page.getByRole("button", { name: "☆ 社区星标", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".fmhy-resource").length === 36,
    );
    await page.getByRole("button", { name: "下一页", exact: true }).click();
    await page
      .getByRole("link", { name: "Resource 36", exact: false })
      .waitFor();
    assert.equal(await page.locator(".fmhy-resource").count(), 2);
    await page.getByRole("button", { name: "上一页", exact: true }).click();
    await page.getByRole("link", { name: "Python Notebook" }).waitFor();
    await page
      .getByRole("button", { name: "收藏 Python Notebook", exact: true })
      .click();
    await page
      .getByRole("button", { name: "取消收藏 Python Notebook", exact: true })
      .waitFor();
    await page.getByRole("button", { name: /我的收藏/ }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".fmhy-resource").length === 1,
    );
    await page.getByRole("button", { name: /我的收藏/ }).click();
    await page.locator("#fmhy-search").fill("Python");
    await page.waitForFunction(
      () => document.querySelectorAll(".fmhy-resource").length === 1,
    );
    await page.locator(".fmhy-resource summary").click();
    assert.equal(
      await page
        .getByRole("link", { name: "GitHub ↗", exact: true })
        .getAttribute("rel"),
      "noopener noreferrer",
    );
    await page.locator("#fmhy-search").fill("nonexistent-query");
    await page
      .getByText("还没有找到资源。试试其他关键词，或关闭筛选。")
      .waitFor();
    await page.locator("#fmhy-search").fill("");
    await page.getByRole("link", { name: "Python Notebook" }).waitFor();
    await page.getByRole("button", { name: "更新目录", exact: true }).click();
    await page.getByRole("button", { name: "正在同步", exact: true }).waitFor();
    await page.getByRole("button", { name: "更新目录", exact: true }).waitFor();
    await page.screenshot({
      path: `test-results/fmhy-${name}.png`,
      fullPage: false,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      "horizontal overflow",
    );
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForFunction(
      () => document.documentElement.dataset.portalTheme === "dark",
    );
    assert.equal(
      await page
        .locator("#fmhy-search")
        .evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(35, 40, 33)",
    );
    await page.screenshot({
      path: `test-results/fmhy-${name}-dark.png`,
      fullPage: false,
    });
    assert.deepEqual(errors, []);
    await context.close();
  } finally {
    await browser.close();
  }
}
console.log(
  "FMHY Chromium/WebKit search, favorites, pagination, refresh and responsive checks passed",
);
