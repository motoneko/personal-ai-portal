import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  serviceWorkers: "block",
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const note = {
  path: "vllm-learning/tensor.md",
  title: "张量与维度",
  updated: 1700000000,
  content: "# 张量\n\n$X$ 的形状。",
};
const other = {
  path: "vllm-learning/other.md",
  title: "另一篇笔记",
  updated: 1700000000,
  content: "# 下一篇",
};
let jobs = [];
let submitted = 0;
const id = "a".repeat(64);
// Real playable PCM fixture; UI tests exercise media events, not speech quality.
const size = 22050 * 12 * 2;
const wav = Buffer.alloc(44 + size);
wav.write("RIFF", 0);
wav.writeUInt32LE(36 + size, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(22050, 24);
wav.writeUInt32LE(44100, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(size, 40);
try {
  await page.goto(base + "/notes/");
  await page
    .locator("#password")
    .fill("preview-only-password-not-for-production");
  await page.locator("#login-form button").click();
  await page.locator("#login-form").waitFor({ state: "hidden" });
  await page.route("**/portal-api/notes*", (route) => {
    const p = new URL(route.request().url()).searchParams.get("path");
    return route.fulfill({
      json: p
        ? p === other.path
          ? other
          : note
        : { state: "ready", notes: [note, other] },
    });
  });
  await page.route("**/portal-api/listen**", (route) => {
    const r = route.request(),
      url = new URL(r.url());
    if (url.pathname.includes("/audio/")) {
      const range = /bytes=(\d+)-(\d*)/.exec(r.headers().range || "");
      const start = range ? Number(range[1]) : 0;
      const end =
        range && range[2]
          ? Math.min(Number(range[2]), wav.length - 1)
          : wav.length - 1;
      return route.fulfill({
        status: range ? 206 : 200,
        contentType: "audio/wav",
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          ...(range
            ? { "Content-Range": `bytes ${start}-${end}/${wav.length}` }
            : {}),
        },
        body: wav.subarray(start, end + 1),
      });
    }
    if (r.method() === "POST") {
      const input = r.postDataJSON();
      assert.equal(input.path, note.path);
      assert.equal(input.part, 0);
      assert.equal(input.source, "hash");
      submitted++;
      jobs = [
        {
          id,
          path: note.path,
          title: "张量 · 1. 开篇",
          state: "writing",
          script: "",
        },
      ];
      return route.fulfill({ status: 202, json: jobs[0] });
    }
    if (r.method() === "DELETE") {
      jobs = [];
      return route.fulfill({ json: { deleted: true } });
    }
    return route.fulfill({
      json: url.searchParams.has("path")
        ? {
            source: "hash",
            configured: true,
            parts: [{ index: 0, title: "开篇", bytes: 500, available: true }],
          }
        : jobs,
    });
  });
  await page.reload();
  await page.getByRole("button", { name: note.title, exact: true }).click();
  await page.getByRole("button", { name: "听笔记", exact: true }).click();
  await page.getByRole("button", { name: "生成本章讲解与音频" }).click();
  await page.getByText("正在整理讲解", { exact: true }).waitFor();
  assert.equal(submitted, 1);
  jobs = [{ ...jobs[0], state: "ready", script: "先看矩阵的行与列。" }];
  const audio = page.locator("audio");
  await audio.waitFor();
  await page.waitForFunction(
    () => document.querySelector("audio")?.readyState >= 1,
  );
  await audio.evaluate((el) => el.play());
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.2,
  );
  assert.equal(
    await page.evaluate(() => navigator.mediaSession.playbackState),
    "playing",
  );
  assert.equal(
    await page.evaluate(() => navigator.mediaSession.metadata.title),
    "张量 · 1. 开篇",
  );
  await audio.evaluate((el) => {
    el.currentTime = 3;
    el.pause();
  });
  await page.waitForFunction(
    (id) => Number(localStorage.getItem("portal.listen." + id)) >= 3,
    id,
  );
  assert.ok(
    Number(
      await page.evaluate(
        (id) => localStorage.getItem("portal.listen." + id),
        id,
      ),
    ) >= 3,
  );
  await page.getByText("播放速度", { exact: true }).last().waitFor();
  await page.getByRole("combobox", { name: "播放速度" }).click();
  await page.getByText("1.5 倍", { exact: true }).click();
  assert.equal(await audio.evaluate((el) => el.playbackRate), 1.5);
  await page.getByRole("button", { name: "收起听笔记", exact: true }).click();
  assert.ok(await audio.isVisible());
  await page.getByRole("button", { name: "展开目录", exact: true }).click();
  await page.getByRole("button", { name: other.title, exact: true }).click();
  await page.getByRole("heading", { name: "下一篇", exact: true }).waitFor();
  await page.getByRole("button", { name: "展开目录", exact: true }).waitFor();
  assert.equal(
    await audio.getAttribute("src"),
    "/portal-api/listen/audio/" + id,
  );
  await page.getByRole("button", { name: "进入阅读模式" }).click();
  assert.ok(await audio.isVisible());
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  fs.mkdirSync("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/listening-mobile.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "听笔记", exact: true }).click();
  await page.getByText("查看讲稿", { exact: true }).click();
  assert.ok(
    await page.getByText("先看矩阵的行与列。", { exact: true }).isVisible(),
  );
  // The completion email opens the exact saved recording without starting a new job.
  await page.goto(
    base + "/notes/?note=" + encodeURIComponent(note.path) + "&listen=" + id,
  );
  await page.locator("audio").waitFor();
  assert.equal(
    await page.locator("audio").getAttribute("src"),
    "/portal-api/listen/audio/" + id,
  );
  assert.equal(submitted, 1, "email link must not generate or charge again");
  await page.getByRole("button", { name: "删除这篇讲解" }).click();
  await page.getByRole("button", { name: "确认", exact: true }).click();
  await audio.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log(
    "Listening browser: generation, real playback, seek persistence, speed, note/reader continuity, mobile layout and deletion passed",
  );
} finally {
  await browser.close();
}
