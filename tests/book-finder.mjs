import assert from "node:assert/strict";

// Intercepts are private to the current page. Never add remote content in CI.
export async function finderFlow(p, mobile) {
  const byName = (name) => p.getByRole("button", { name, exact: true });
  const list = p.locator(".bf-list"),
    rows = list.locator("article"),
    input = p.getByLabel("搜索在线书目");
  const search = (term) =>
    input.fill(term).then(() => byName("搜索书目").click());
  const routes = [];
  async function intercept(path, fn) {
    const pattern = "**/portal-api/books" + path;
    await p.route(pattern, fn);
    routes.push([pattern, fn]);
  }
  const page = Array.from({ length: 25 }, (_, i) => ({
    key: "demo" + i,
    version: "v" + i,
    year: 2000 + i,
    author: "示例作者",
    title: "示例书" + i,
    format: i % 2 ? "pdf" : "txt",
    language: i % 2 ? "English" : "Chinese",
    publisher: "示例出版社",
    bytes: (i + 1) * 1024 * 1024,
    link: "https://library.example/book/" + i,
    page: 1,
    expiresAt: i === 0 ? 1 : Date.now() + 1000000,
  }));
  page[2].title = page[0].title;
  const applications = [];
  let calls = 0,
    complete = false,
    jobs = [];
  await intercept("/search", async (r) => {
    const args = r.request().postDataJSON();
    calls++;
    assert.equal(args.query, "示例书");
    if (args.refresh) page[0].expiresAt = Date.now() + 1000000;
    const books =
      args.page === 1
        ? page
        : [
            page[24],
            { ...page[3], key: "other", title: "第二页书籍", page: 2 },
          ];
    await r.fulfill({
      json: { books, page: args.page, more: args.page === 1 },
    });
  });
  await intercept("/queue", async (r) => {
    if (r.request().method() === "POST") {
      const { items } = r.request().postDataJSON();
      applications.push(items.map((i) => i.key));
      jobs = items.map(({ key }, i) => ({
        state: i ? "waiting" : "running",
        book: page.find((b) => b.key === key),
      }));
    }
    await r.fulfill({
      json: complete ? jobs.map((j) => ({ ...j, state: "done" })) : jobs,
    });
  });
  await intercept("", async (r) => {
    const real = await (await r.fetch()).json();
    if (complete)
      real.push({
        id: "demo0",
        title: page[0].title,
        author: "示例作者",
        kind: "txt",
        shelf: "电子书",
        archived: false,
        page: 1,
        cover: -1,
        total: 1,
      });
    await r.fulfill({ json: real });
  });
  await intercept("/demo0/file", (r) =>
    r.fulfill({ body: "找书阅读示例正文" }),
  );
  await intercept("/demo0/progress", (r) => r.fulfill({ json: { ok: true } }));
  try {
    if (!mobile) {
      await p.mouse.click(4, 4);
      assert.equal(await list.isVisible(), true, "backdrop dismissed finder");
    }
    await search("示例书");
    await rows.nth(24).waitFor();
    const within = await input.evaluate((el) => {
      const box = el.parentElement.getBoundingClientRect(),
        rect = el.getBoundingClientRect();
      return rect.bottom <= box.bottom + 1 && rect.top >= box.top - 1;
    });
    assert.ok(within, "search field escaped its container");
    await rows.first().getByRole("button", { name: "刷新书目" }).waitFor();
    await input.fill("未提交的草稿");
    assert.equal(await rows.count(), 25);
    await byName("加载更多版本").click();
    await list.locator(".data b").filter({ hasText: "第二页书籍" }).waitFor();
    assert.equal(await rows.count(), 26);
    const position = () => list.evaluate((el) => el.scrollTop);
    await list.evaluate((el) => (el.scrollTop = 406));
    await p.waitForFunction(
      () => document.querySelector(".bf-list").scrollTop > 400,
    );
    const offset = await position();
    await byName("管理账号").click();
    await byName("返回").click();
    await list.waitFor();
    await p.getByText("书目已刷新，请确认版本后再次添加。").waitFor();
    assert.equal(calls, 3);
    assert.equal(applications.length, 0);
    assert.equal(await position(), offset);
    assert.equal(await input.inputValue(), "未提交的草稿");
    await byName("收起").click();
    await list.waitFor({ state: "hidden" });
    await byName("找书").click();
    await list.waitFor();
    assert.equal(await position(), offset);
    assert.equal(await rows.count(), 26);
    await rows.nth(5).locator(".hit").click();
    if (mobile) {
      await p.getByRole("dialog", { name: "版本详情" }).waitFor();
      await byName("返回").click();
      await list.waitFor();
      assert.equal(await position(), offset);
    } else {
      assert.ok((await p.locator(".bf .info").innerText()).includes("2005"));
    }
    await p.getByLabel("格式", { exact: true }).selectOption("txt");
    assert.equal(await rows.count(), 13);
    await byName("更多").click();
    await p.getByLabel("文件大小", { exact: true }).selectOption("5");
    assert.equal(await rows.count(), 3);
    await byName("清除筛选").click();
    await byName("更多").click();

    await rows.first().getByRole("button", { name: "加入书架" }).waitFor();
    assert.equal(calls, 3);
    assert.equal(applications.length, 0);
    await byName("知道了").click();
    await byName("多选").click();
    for (const index of [0, 2])
      await rows.nth(index).getByRole("checkbox").check();
    await byName("加入队列").click();
    await byName("仍然添加").click();
    await list.waitFor();
    await rows.first().getByRole("button", { name: "添加中" }).waitFor();
    assert.deepEqual(applications, [["demo0", "demo2"]]);
    await byName("收起").click();
    await list.waitFor({ state: "hidden" });
    complete = true;
    await byName("打开《示例书0》").waitFor();
    await byName("找书").click();
    await rows.first().getByRole("button", { name: "打开阅读" }).click();
    await p.getByText("找书阅读示例正文").first().waitFor();
    await byName("返回书架").click();
    await list.waitFor();
    assert.equal(await input.inputValue(), "未提交的草稿");
    assert.equal(await rows.count(), 26);
    assert.equal(applications.length, 1);
    assert.ok(
      await p.evaluate(
        () => document.querySelector(".bf").scrollWidth <= innerWidth + 1,
      ),
    );
  } finally {
    for (const [pattern, fn] of routes) await p.unroute(pattern, fn);
  }
}
