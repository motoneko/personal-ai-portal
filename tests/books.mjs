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
    await p.goto(base + "/books/");
    await p
      .locator("#password")
      .fill("preview-only-password-not-for-production");
    await p.locator("#login-form button").click();
    await btn("打开《阿衰》").waitFor();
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
    await exit();
    await open("epub").click();
    await ready();
    await reader.locator("h1").getByText("首章").waitFor();
    await p.waitForFunction(
      () =>
        document.querySelector(".bk-reader article img")?.naturalWidth === 1,
    );
    await btn("下一页").click();
    await reader.getByText("第二章").waitFor();
    await exit();
    await open("cbz").click();
    await ready();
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
