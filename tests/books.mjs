import { finderFlow } from "./book-finder.mjs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { chromium, webkit, devices } from "playwright";

const base = process.env.PORTAL_TEST_URL || "http://127.0.0.1:8090";
const chromiumOptions = {
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
};
const printer = await chromium.launch(chromiumOptions);
const paper = await printer.newPage();
await paper.setContent("<p>First</p><p style='break-before:page'>Second</p>");
const pdf = await paper.pdf();
await printer.close();

function archive(ext) {
  return execFileSync("python3", [
    "-c",
    `
import base64,io,sys,zipfile
pic=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
out=io.BytesIO()
with zipfile.ZipFile(out,"w") as z:
 if sys.argv[1]=="cbz":
  for i in range(4): z.writestr(str(i)+".png",pic)
 else:
  z.writestr("META-INF/container.xml","<container><rootfiles><rootfile full-path='OPS/book.opf'/></rootfiles></container>")
  z.writestr("OPS/book.opf","<package><manifest><item id='one' href='one.xhtml'/><item id='two' href='two.xhtml'/></manifest><spine><itemref idref='one'/><itemref idref='two'/></spine></package>")
  z.writestr("OPS/one.xhtml","<h1>首章</h1><img src='art.png'/><script>throw Error('external script')</script>")
  z.writestr("OPS/art.png",pic)
  z.writestr("OPS/two.xhtml","<p>第二章</p>")
sys.stdout.buffer.write(out.getvalue())
`,
    ext,
  ]);
}
const fixture = {
  md: Buffer.from("# 章节测试\n\n**文字**"),
  txt: Buffer.from("燕子归来。\n".repeat(1200)),
  pdf,
  epub: archive("epub"),
  cbz: archive("cbz"),
};

for (const engine of [chromium, webkit]) {
  const browser = await engine.launch(
    engine === chromium ? chromiumOptions : {},
  );
  try {
    const ctx = await browser.newContext({
      ...(engine === webkit
        ? devices["iPhone 13"]
        : { viewport: { width: 1220, height: 870 } }),
      serviceWorkers: "block",
      colorScheme: engine === webkit ? "dark" : "light",
    });
    const p = await ctx.newPage();
    const fonts = [];
    p.on("request", (r) => {
      if (r.url().includes("noto-sans-sc-chinese-simplified-"))
        fonts.push(r.url());
    });
    // Keep playback deterministic even on CI hosts without installed voices.
    await p.addInitScript(() => {
      let current;
      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        configurable: true,
        value: class {
          constructor(text) {
            this.text = text;
          }
        },
      });
      Object.defineProperty(window, "speechSynthesis", {
        configurable: true,
        value: {
          getVoices: () => [
            {
              name: "测试声音",
              lang: "zh-CN",
              voiceURI: "local",
              localService: true,
            },
          ],
          speak: (u) => {
            current = u;
            window.spoken = u.text;
            window.spokenRate = u.rate;
          },
          cancel: () => {
            current = null;
            window.spoken = "";
          },
          complete: () => current?.onend(),
        },
      });
    });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(12000);
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const tag = engine.name() + Date.now();
    const name = (ext) => tag + "-" + ext;
    const open = (ext) => btn("打开《" + name(ext) + "》");
    const edit = (ext) => btn("整理《" + name(ext) + "》");
    const reader = p.locator(".bk-reader");
    const panel = p.locator(".bk-panel");
    const exit = async () => {
      await btn("返回书架").click();
      await reader.waitFor({ state: "hidden" });
    };
    async function ready() {
      await reader.waitFor();
      await p.locator(".bk-loading").waitFor({ state: "hidden" });
      assert.equal(
        await reader.getByRole("alert").count(),
        0,
        await reader.innerText(),
      );
    }
    if (engine === webkit) {
      // The first session request may outlast the old eight-second deadline.
      await p.route(
        "**/portal-api/session",
        async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 8300));
          await route.continue();
        },
        { times: 1 },
      );
    }
    await p.goto(base + "/books/");
    await p
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await p.locator("#login-form button").click();
    await btn("打开《阿衰》").waitFor({ timeout: 20000 });
    if (engine === webkit)
      assert.deepEqual(fonts, [], "mobile reader requested full CJK fonts");
    assert.equal(
      await p
        .locator(".bk-cell")
        .filter({ hasText: /唐诗八首|桃花源记|爱莲说/ })
        .count(),
      0,
    );
    await p.route("**/portal-api/ashuai/**", async (r) => {
      const name = new URL(r.request().url()).pathname.split("/").pop();
      if (name === "state") return r.fulfill({ json: [] });
      if (name === "more")
        return r.fulfill({ json: { volumes: [], issues: [] } });
      return r.fulfill({
        json: [{ id: "1", title: name === "volumes" ? "第01卷(一)" : "第1期" }],
      });
    });
    await p.evaluate(() => (window.shelfDocument = true));
    await btn("打开《阿衰》").click();
    await p.locator(".bk-comic .ash").waitFor();
    assert.equal(new URL(p.url()).pathname, "/books/");
    assert.equal(await p.evaluate(() => window.shelfDocument), true);
    await p.locator(".ash-shelf-link a").first().click();
    await btn("打开《阿衰》").waitFor();
    assert.equal(await p.evaluate(() => window.shelfDocument), true);
    let bound = false,
      calls = 0,
      searches = 0;
    const origins = ["https://library.example", "https://alternate.example"];
    await p.route("**/portal-api/books/account", async (r) => {
      const req = r.request();
      if (req.method() === "POST") {
        calls++;
        assert.deepEqual(req.postDataJSON(), {
          email: "reader@example.org",
          password: "fixture password",
          origins,
        });
        if (calls === 1)
          return r.fulfill({ status: 409, json: { error: "请检查账号" } });
        bound = true;
      } else if (req.method() === "DELETE") bound = false;
      return r.fulfill({
        json: bound
          ? { mode: "auto", origin: origins[1], origins }
          : { mode: "unbound", origins },
      });
    });
    await p.route("**/portal-api/books/search", async (r) => {
      searches++;
      assert.deepEqual(r.request().postDataJSON(), {
        source: "zlibrary",
        query: "红楼梦",
        page: 1,
      });
      return r.fulfill({
        json: [
          {
            title: "紅樓夢",
            author: "曹雪芹",
            key: "demo",
            link: origins[1] + "/book/42/abc123",
            format: "epub",
          },
        ],
      });
    });
    await btn("找书").click();
    await btn("绑定账号").click();
    assert.equal(await panel.getByText("古登堡计划").count(), 0);
    assert.equal(await panel.locator(".bk-hosts code").count(), 2);
    const password = panel.getByLabel("Z-Library 密码");
    assert.equal(await password.getAttribute("type"), "password");
    await panel.getByLabel("Z-Library 邮箱").fill("reader@example.org");
    await password.fill("fixture password");
    await btn("登录并保存").click();
    await panel.getByRole("alert").waitFor();
    assert.equal(await password.inputValue(), "");
    await password.fill("fixture password");
    await btn("登录并保存").click();
    await btn("管理账号").waitFor();
    assert.equal(calls, 2);
    assert.ok(!(await panel.innerText()).includes("fixture password"));
    await panel.getByLabel("搜索在线书目").fill("红楼梦");
    assert.equal(searches, 0);
    await btn("搜索书目").click();
    await btn("加入书架").waitFor();
    assert.equal(searches, 1);
    assert.equal(
      decodeURIComponent(
        await panel.locator(".bk-zlinks a").getAttribute("href"),
      ),
      origins[1] + "/s/红楼梦",
    );
    await finderFlow(p, engine === webkit);
    await btn("管理账号").click();
    await btn("解除绑定").click();
    await btn("确认解除").click();
    await btn("绑定账号").waitFor();
    assert.ok(!bound && (await btn("搜索书目").isDisabled()));
    assert.equal(await panel.locator(".bk-online article").count(), 0);
    await btn("收起").click();
    await panel.waitFor({ state: "hidden" });
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await btn("导入书籍").click();
    await p.locator("input[type=file]").setInputFiles(
      Object.entries(fixture).map(([ext, buffer]) => ({
        name: name(ext) + "." + ext,
        mimeType: "application/octet-stream",
        buffer,
      })),
    );
    await panel.waitFor({ state: "hidden" });
    await p.getByLabel("查找藏书").fill(tag);
    assert.equal(await p.locator(".bk-open").count(), 5);
    await Promise.all([
      p.locator(".bk-opening .bk-turn").first().waitFor(),
      open("txt").click(),
    ]);
    await ready();
    await btn("听书").click();
    await btn("播放朗读").click();
    assert.ok((await p.evaluate(() => window.spoken)).includes("燕子"));
    await p.getByLabel("朗读速度").selectOption("1.5");
    assert.equal(await p.evaluate(() => window.spokenRate), 1.5);
    await btn("暂停朗读").click();
    assert.equal(await p.evaluate(() => window.spoken), "");
    await btn("下一句").click();
    assert.equal(await p.getByLabel("本页朗读进度").inputValue(), "2");
    await btn("关闭听书").click();
    await btn("下一页").click();
    await p
      .locator(".bk-reader output")
      .getByText("2 / 2", { exact: true })
      .waitFor();
    await exit();
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.reload();
    await btn("在读").click();
    await open("txt").click();
    await ready();
    assert.equal(await reader.locator("output").innerText(), "2 / 2");
    await btn("读完").click();
    await reader.waitFor({ state: "hidden" });
    await btn("已读").click();
    await edit("txt").click();
    await panel.getByLabel("分类").fill("测试分类");
    await btn("归档").click();
    await panel.waitFor({ state: "hidden" });
    assert.equal(await open("txt").count(), 0);
    await btn("已归档").click();
    await edit("txt").click();
    assert.equal(await panel.getByLabel("分类").inputValue(), "测试分类");
    await btn("恢复到书架").click();
    await panel.waitFor({ state: "hidden" });
    await btn("全部").click();
    await p.getByLabel("按分类筛选").selectOption("测试分类");
    await open("txt").waitFor();
    assert.equal(await open("md").count(), 0);
    await p.getByLabel("按分类筛选").selectOption("");
    await open("md").click();
    await ready();
    assert.equal(await reader.locator("h1").innerText(), "章节测试");
    await btn("听书").click();
    await btn("播放朗读").click();
    assert.equal(await p.evaluate(() => window.spoken), "章节测试");
    await exit();
    await p.waitForFunction(() => window.spoken === "");
    await open("epub").click();
    await ready();
    await reader.locator("h1").getByText("首章").waitFor();
    await p.waitForFunction(
      () =>
        document.querySelector(".bk-reader article img")?.naturalWidth === 1,
    );
    await btn("听书").click();
    await btn("播放朗读").click();
    assert.equal(await p.evaluate(() => window.spoken), "首章");
    await p.evaluate(() => window.speechSynthesis.complete());
    await reader.locator("article").getByText("第二章").waitFor();
    await reader
      .getByRole("region", { name: "听书控制" })
      .getByText("第二章")
      .waitFor();
    await p.waitForFunction(() => window.spoken === "第二章");
    await exit();
    await open("cbz").click();
    await ready();
    assert.equal(await btn("听书").count(), 0);
    await p.waitForFunction(
      () =>
        Array.from(document.querySelectorAll(".bk-scroll img")).filter(
          (el) => el.naturalWidth > 0,
        ).length === 4,
    );
    await btn("下一页").click();
    await reader.getByAltText("第 2 页").waitFor();
    await exit();
    await open("pdf").click();
    await ready();
    assert.ok(await reader.locator("canvas").evaluate((el) => el.width >= 850));
    await btn("听书").click();
    await btn("播放朗读").click();
    assert.equal(await p.evaluate(() => window.spoken), "First");
    await btn("关闭听书").click();
    await btn("下一页").click();
    await ready();
    assert.equal(await reader.locator("output").innerText(), "2 / 2");
    await exit();
    for (const ext of Object.keys(fixture)) {
      await edit(ext).click();
      await btn("删除").click();
      await btn("确认删除").click();
      await panel.waitFor({ state: "hidden" });
      assert.equal(await open(ext).count(), 0);
    }
    await p.goto(base + "/books/?import=ashuai");
    await p.getByRole("dialog", { name: "导入阿衰单行本" }).waitFor();
    await p.locator("input[type=file]").setInputFiles({
      name: name("cbz") + ".cbz",
      mimeType: "application/octet-stream",
      buffer: fixture.cbz,
    });
    await panel.waitFor({ state: "hidden" });
    await p.getByLabel("按分类筛选").selectOption("阿衰");
    await edit("cbz").click();
    assert.equal(await panel.getByLabel("分类").inputValue(), "阿衰");
    await btn("删除").click();
    await btn("确认删除").click();
    await panel.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log(
      engine.name(),
      "books import, animation, reading all formats, prefetch, progress, archive and removal passed",
    );
  } finally {
    await browser.close();
  }
}
