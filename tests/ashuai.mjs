import { mkdir } from "node:fs/promises";
import assert from "node:assert/strict";
import { chromium, webkit, devices } from "playwright";

const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const volumes = Array.from({ length: 10 }, (_, i) => ({
  id: String(i + 1),
  title: "第0" + (1 + Math.floor(i / 5)) + "卷(" + "一二三四五"[i % 5] + ")",
}));
const issues = [
  { id: "31", title: "第1期" },
  { id: "32", title: "我的漫画故事" },
];
await mkdir("test-results", { recursive: true });
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(
    engine === chromium
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined }
      : {},
  );
  try {
    const ctx = await browser.newContext({
      ...devices["iPhone 13"],
      colorScheme: engine === webkit ? "dark" : "light",
      serviceWorkers: "block",
    });
    const p = await ctx.newPage();
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    let state = [],
      moreAvailable = false,
      originalAvailable = true,
      images = 0,
      fail = true;
    const extraImages = ["1", "2"].map(
      (n) => "https://img.testrainshine.top/prod/74/74291/88/" + n + "_abc.jpg",
    );
    await p.route("https://img.testrainshine.top/**", (r) =>
      r.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="760"><rect width="400" height="760" fill="#9ddac5"/></svg>',
      }),
    );
    await p.route("**/portal-api/ashuai/**", async (r) => {
      const [book, id, n] = new URL(r.request().url()).pathname
        .split("/")
        .slice(3);
      if (book === "state") {
        if (r.request().method() === "GET") return r.fulfill({ json: state });
        const pos = r.request().postDataJSON();
        state = state.filter(
          (v) =>
            v.book !== pos.book ||
            v.id !== pos.id ||
            !!v.bookmark !== !!pos.bookmark ||
            (v.bookmark && v.page !== pos.page),
        );
        if (!pos.remove) state.unshift(pos);
        return r.fulfill({ json: pos });
      }
      if (book === "more") {
        if (!moreAvailable)
          return r.fulfill({ status: 502, json: { error: "offline" } });
        return r.fulfill({
          json: {
            volumes: [
              { id: "n31", title: "第31册" },
              { id: "n44", title: "第44册" },
            ],
            issues: [
              { id: "n168", title: "第168期" },
              { id: "n249", title: "第249期" },
              { id: "n250", title: "第249期（2）" },
              { id: "n282", title: "第282话" },
            ],
          },
        });
      }
      if (!id && !originalAvailable)
        return r.fulfill({ status: 502, json: { error: "offline" } });
      if (!id)
        return r.fulfill({ json: book === "volumes" ? volumes : issues });
      if (id.startsWith("n"))
        return r.fulfill({ json: { count: 2, images: extraImages } });
      if (!n) return r.fulfill({ json: { count: 6 } });
      images++;
      if (id === "31" && n === "1" && fail) {
        fail = false;
        return r.fulfill({ status: 502, body: "offline" });
      }
      // Original test shapes only. No dependency on the content provider.
      return r.fulfill({
        contentType: "image/svg+xml",
        body:
          '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="' +
          (n === "2" ? 930 : 780) +
          '"><rect width="100%" height="100%" fill="#fff4ce"/><rect x="12" y="14" width="376" height="340" fill="#9ddac5"/><text x="160" y="220" font-size="100">' +
          n +
          "</text></svg>",
      });
    });
    const button = (name) => p.getByRole("button", { name, exact: true });
    const loaded = (n) =>
      p.locator('.ash-paper[data-page="' + n + '"][data-loaded]').waitFor();
    const checkPage = (n) =>
      p
        .locator(".ash-bottom output")
        .getByText(n + " / 6", { exact: true })
        .waitFor();
    await p.goto(base + "/ashuai/");
    await p
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await p.locator("#login-form button").click();
    await button("开始阅读").waitFor();
    await p.getByText("2 卷 · 10 篇").waitFor();
    assert.equal(images, 0);
    assert(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await p.screenshot({
      path: "test-results/ashuai-" + engine.name() + ".png",
      scale: "css",
      fullPage: true,
    });
    await p.getByLabel("查找章节").fill("2");
    assert.equal(await p.locator(".ash-entry").count(), 5);
    await button("第02卷(一)").waitFor();
    await p.getByLabel("查找章节").fill("");
    await button("开始阅读").tap();
    await loaded(1);
    await loaded(2);
    await p.locator('.ash-paper[data-page="4"][data-loaded]').waitFor();
    await checkPage(1);
    await button("下一页").tap();
    await checkPage(2);
    const saved = p.waitForResponse(
      (r) =>
        r.url().endsWith("/ashuai/state") &&
        r.request().postDataJSON()?.page === 2 &&
        r.request().postDataJSON()?.fraction > 0.15,
    );
    await p.locator(".ash-stream").evaluate((el) => (el.scrollTop += 180));
    await p.waitForFunction(() => location.hash === "#volumes/1/2");
    await saved;
    assert(
      state[0].fraction > 0.15 && state[0].fraction < 0.25,
      JSON.stringify(state),
    );
    await button("添加书签").tap();
    await button("移除书签").waitFor();
    await button("返回书架").tap();
    await button("继续阅读").waitFor();
    await p.reload();
    await button("继续阅读").tap();
    await loaded(2);
    await checkPage(2);
    const atSavedOffset = () =>
      p.waitForFunction(
        () =>
          Math.abs(
            document.querySelector(".ash-stream").scrollTop -
              document.querySelector(".ash-paper").offsetHeight -
              180,
          ) < 3,
      );
    await atSavedOffset();
    await p.evaluate(() =>
      document.documentElement.setAttribute("data-session-pending", ""),
    );
    await p.locator("dialog").waitFor({ state: "hidden" });
    await p.evaluate(() =>
      document.documentElement.removeAttribute("data-session-pending"),
    );
    await p.locator("dialog").waitFor();
    await atSavedOffset();
    await checkPage(2);
    await p.touchscreen.tap(185, 290);
    await p.locator(".ash-top").waitFor({ state: "hidden" });
    await p.touchscreen.tap(185, 290);
    await button("阅读设置").tap();
    await button("左右翻页").tap();
    await button("夜间调暗 关").tap();
    await button("收起面板").tap();
    await p.locator(".ash-stream.single.dim").waitFor();
    await p
      .locator('.ash-paper[data-page="5"][data-loaded]')
      .waitFor({ state: "attached" });
    await p.touchscreen.tap(340, 320);
    await checkPage(3);
    await p.locator(".ash-stream").evaluate((el) => {
      function fire(type, x) {
        const e = new Event(type, { bubbles: true });
        const touch = { clientX: x, clientY: 240 };
        Object.assign(e, {
          touches: type === "touchstart" ? [touch] : [],
          changedTouches: [touch],
        });
        el.dispatchEvent(e);
      }
      fire("touchstart", 300);
      fire("touchend", 70);
    });
    await checkPage(4);
    await p.keyboard.press("ArrowRight");
    await checkPage(5);
    await button("下一页").tap();
    await checkPage(6);
    await button("下一页").tap();
    await p.locator(".ash-top").getByText("单行本 · 第01卷(二)").waitFor();
    await checkPage(1);
    await p
      .locator('.ash-paper[data-page="4"][data-loaded]')
      .waitFor({ state: "attached" });
    await checkPage(1);
    await button("目录").tap();
    await p.locator(".ash-sheet").getByText("第01卷(三)").tap();
    await p.locator(".ash-top").getByText("单行本 · 第01卷(三)").waitFor();
    await button("返回书架").tap();
    await button("书签 1").tap();
    await p.locator(".ash-marks button").first().tap();
    await loaded(2);
    await checkPage(2);
    await p.getByRole("dialog").getByRole("button", { name: "移除书签" }).tap();
    await button("返回书架").tap();
    await button("书签").waitFor();
    await button("连载版").tap();
    await button("第1期").tap();
    await button("重试此页").tap();
    await loaded(1);
    await button("返回书架").tap();
    await button("连载版").waitFor();
    await p.getByText("后续目录暂时无法加载。", { exact: false }).waitFor();
    moreAvailable = true;
    await button("重试").tap();
    await button("连载版").tap();
    await p.locator(".ash-parts button").last().tap();
    await p
      .locator(".ash-start strong")
      .getByText("第168期", { exact: false })
      .waitFor();
    await p.getByLabel("查找章节").fill("249");
    assert.equal(await p.locator(".ash-entry").count(), 2);
    await p.getByLabel("查找章节").fill("");
    await p.locator(".ash-filter button").tap();
    assert.equal(await p.locator(".ash-entry").first().innerText(), "第282话");
    await button("第282话").tap();
    await loaded(1);
    assert.equal(
      await p.locator(".ash-paper img").first().getAttribute("src"),
      extraImages[0],
    );
    await button("下一页").tap();
    await loaded(2);
    await p.waitForURL("**/#issues/n282/2");
    await button("添加书签").tap();
    await button("移除书签").waitFor();
    await button("返回书架").tap();
    await button("书签 1").waitFor();
    await button("单行本").tap();
    await p.getByLabel("查找章节").fill("第31册");
    await p.locator(".ash-entry").first().tap();
    await loaded(1);
    await p.locator(".ash-top").getByText("单行本 · 第31册").waitFor();
    await button("返回书架").tap();
    originalAvailable = false;
    await p.reload();
    await button("书签 1").tap();
    await p.locator(".ash-marks button").first().tap();
    await loaded(2);
    await p.waitForURL("**/#issues/n282/2");
    await p.reload();
    await loaded(2);
    await p.locator(".ash-top").getByText("连载版 · 第282话").waitFor();
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "mobile comic shelf, resume, bookmarks, navigation and retry passed",
    );
  } finally {
    await browser.close();
  }
}
