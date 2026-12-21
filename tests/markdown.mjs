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
  viewport: { width: 1440, height: 1100 },
  serviceWorkers: "block",
});
const page = await context.newPage();
const errors = [],
  remote = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("request", (r) => {
  if (!r.url().startsWith(base) && !r.url().startsWith("data:"))
    remote.push(r.url());
});
const markdown =
  String.raw`---
title: 张量与维度
tags: [attention, tensor]
---
# 张量与维度

| 符号 | 含义 | 典型形状 | 典型值 |
| :--- | :---: | ---: | --- |
| $L$ | 序列长度(sequence length / # tokens) | scalar | 1-128K |
| $d_h$ | 单 head 维度 = $d / n_h$ | scalar | 通常 64-128 |
| $n_{kv}$ | KV head 数(GQA 时 < $n_h$) | scalar | 8(GQA Llama-3) |
| $X$ | 输入序列 | $\mathbb{R}^{L \times d}$ | — |
| $W_Q, W_K, W_V, W_O$ | 投影矩阵 | $\mathbb{R}^{d \times d}$ | — |
| $M$ | causal:上三角 $-\infty$ | $\mathbb{R}^{L \times L}$ | — |

中文行内公式$d_h=\frac{d}{n_h}$，紧接文字。转义美元 \$5 和 \$10。价格 $5 和 $10。

$$
\begin{aligned}
S &= \frac{QK^T}{\sqrt{d_k}} \\
P &= \operatorname{softmax}(S+M)
\end{aligned}
$$

\(x^2\) 与 \[\begin{pmatrix}1&2\\3&4\end{pmatrix}\]

==高亮内容== 与 ~~删除内容~~，H<sub>2</sub>O，x<sup>2</sup>。

- [x] 已完成任务
- [ ] 待办任务
  - 嵌套列表

3. 保留有序列表起点
4. 下一项

> [!warning]- 折叠提示
> 带有 **加粗** 和 $L$ 的提示正文。

> 普通引用

脚注引用[^attention]。

[^attention]: 注意力计算的注释，含 $d_k$。

[[其他目录笔记|跨目录双链]] 和 [[#张量与维度|本页标题]]、[[#^example|块引用]]。

块引用目标。 ^example

[[不存在的笔记]]

![[image.png]]

![未同步图片](https://external.invalid/tracker.png)

![[其他目录笔记|嵌入内容]]

%% 这是隐藏注释 %%

%% 多行注释

注释的第二段
%%

<details><summary>更多说明</summary>安全的折叠正文</details>

[危险](javascript:alert(1))
<script>window.MARKDOWN_XSS=true</script>
<img src="https://external.invalid/x" onerror="window.MARKDOWN_XSS=true">

$\href{javascript:alert(1)}{恶意}$

$\includegraphics{https://external.invalid/math.png}$

$\notARealCommand{x}$
` +
  '\n\n`$inline_code$ [[literal]] ==literal==`\n\n```python\n$not_math$\n[[not_a_link]]\n%% keep code %%\n```\n\n```mermaid\nflowchart LR\n  A[输入<br/>张量] --> B[输出]\n```\n\n```mermaid\nnot a diagram\n```\n\n```mermaid\n%%{init: {"securityLevel": "loose"}}%%\nflowchart LR\n A-->B\n```';
const diagrams = [
  "classDiagram\nclass Worker {\n  <<interface>>\n  +run()\n}\nWorker <|-- Agent",
  "sequenceDiagram\nClient->>HTTP: Request <token>\nHTTP-->>Client: Response",
  "stateDiagram-v2\n[*] --> Working\nWorking --> [*]",
  "flowchart LR\n A[First] --> B[Second] --> C[Third] --> D[Fourth] --> E[Fifth] --> F[Last]",
  "flowchart LR\n A[<img src='https://external.invalid/x'>] --> B",
]
  .map((code) => "~~~Mermaid\n" + code + "\n~~~")
  .join("\n\n");
const notes = [
  { path: "vllm-learning/tensor.md", title: "张量与维度", updated: 1700000000 },
  { path: "研究/其他目录笔记.md", title: "其他目录笔记", updated: 1700000000 },
];
try {
  await page.route("**/portal-api/notes*", (r) =>
    r.fulfill({
      json: new URL(r.request().url()).searchParams.has("path")
        ? { ...notes[0], content: markdown + "\n\n" + diagrams }
        : { state: "available", notes },
    }),
  );
  await page.goto(base + "/notes/");
  await page
    .locator("#password")
    .fill("preview-only-password-not-for-production");
  await page.locator("#login-form button").click();
  await page.locator("#login-form").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "张量与维度", exact: true }).click();
  await page.locator(".markdown-note table").waitFor();
  assert.equal(
    await page
      .locator(".reader-surface")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgba(0, 0, 0, 0)",
  );
  assert.equal(await page.locator("table tbody tr").count(), 6);
  assert.equal(await page.locator("table .katex").count(), 12);
  assert.equal(await page.locator("table .note-math-error").count(), 0);
  assert.ok((await page.locator(".katex-display").count()) >= 2);
  assert.ok((await page.locator(".katex math").count()) > 10);
  assert.equal(
    await page.locator(".note-properties").getAttribute("open"),
    null,
  );
  assert.equal(await page.locator("mark").innerText(), "高亮内容");
  assert.equal(await page.locator("del").innerText(), "删除内容");
  assert.equal(
    await page.getByRole("img", { name: "已完成", exact: true }).count(),
    1,
  );
  assert.equal(
    await page.getByRole("img", { name: "未完成", exact: true }).count(),
    1,
  );
  assert.equal(await page.locator('ol[start="3"]').count(), 1);
  assert.equal(await page.locator(".note-callout").getAttribute("open"), null);
  await page.getByText("折叠提示", { exact: true }).click();
  assert.notEqual(
    await page.locator(".note-callout").getAttribute("open"),
    null,
  );
  assert.equal(
    await page.getByRole("link", { name: "跨目录双链" }).getAttribute("href"),
    "/notes/?note=" + encodeURIComponent("研究/其他目录笔记.md"),
  );
  const fragment = await page
    .getByRole("link", { name: "本页标题" })
    .getAttribute("href");
  await page.getByRole("link", { name: "本页标题" }).click();
  assert.equal(new URL(page.url()).hash, fragment);
  assert.ok(await page.locator('[id="note-md-^example"]').count());
  assert.ok(await page.locator('a[href="#note-md-fn-attention"]').count());
  assert.equal(
    await page.locator(".note-unresolved").innerText(),
    "不存在的笔记",
  );
  assert.equal(await page.locator(".note-attachment").count(), 2);
  assert.equal(
    await page.getByText("这是隐藏注释", { exact: false }).count(),
    0,
  );
  assert.equal(await page.locator("pre .katex, code .katex").count(), 0);
  assert.match(
    await page.locator(".note-code-block code").first().textContent(),
    /\$not_math\$\n\[\[not_a_link\]\]\n%% keep code %%/,
  );
  assert.equal(
    await page
      .locator(
        ".markdown-note script, .markdown-note iframe, .markdown-note img:not(.note-diagram-scroll > img)",
      )
      .count(),
    0,
  );
  assert.equal(await page.evaluate(() => window.MARKDOWN_XSS), undefined);
  assert.equal(
    await page.locator('.markdown-note a[href^="javascript:"]').count(),
    0,
  );
  assert.ok((await page.locator(".note-math-error").count()) >= 1);
  assert.match(
    await page.locator(".markdown-note").innerText(),
    /价格 \$5 和 \$10/,
  );
  assert.equal(
    await page.getByText("注释的第二段", { exact: false }).count(),
    0,
  );
  const figures = page.locator("figure.note-diagram");
  assert.equal(await figures.count(), 8);
  for (let index = 0; index < 8; index++) {
    const figure = figures.nth(index);
    await figure.scrollIntoViewIfNeeded();
    if ([1, 2, 7].includes(index)) {
      await figure.getByText("图表暂无法预览", { exact: false }).waitFor();
      assert.ok(await figure.locator("pre").isVisible());
      assert.equal(await figure.locator("img").count(), 0);
      continue;
    }
    const image = figure.getByRole("img", { name: "Mermaid 图表预览" });
    await image.waitFor();
    await image.evaluate((el) => el.decode());
    assert.ok(
      await image.evaluate(
        (el) =>
          el.complete &&
          el.naturalWidth > 0 &&
          el.src.startsWith("data:image/svg+xml"),
      ),
    );
    assert.equal(await figure.locator("pre").count(), 0);
  }
  assert.equal(await page.locator('.note-diagram [role="status"]').count(), 3);
  const first = figures.first();
  await first.getByRole("button", { name: "查看源码" }).click();
  assert.match(await first.locator("code").textContent(), /输入<br\/>张量/);
  await first.getByRole("button", { name: "查看图表" }).click();
  await first.locator("img").waitFor();
  const svg = async (figure) =>
    figure
      .locator("img")
      .evaluate(
        (el) =>
          new DOMParser().parseFromString(
            decodeURIComponent(el.src.split(",").slice(1).join(",")),
            "image/svg+xml",
          ).documentElement.textContent,
      );
  assert.match(await svg(figures.nth(3)), /interface/);
  assert.match(await svg(figures.nth(4)), /HTTP/);
  assert.match(await svg(figures.nth(4)), /<token>/);
  const before = await first.locator("img").getAttribute("src");
  assert.ok(before);
  fs.mkdirSync("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/markdown-desktop.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "显示设置", exact: true }).click();
  await page.getByRole("combobox", { name: "阅读主题" }).click();
  await page.getByRole("option", { name: "深色阅读", exact: true }).click();
  await page.getByRole("button", { name: "收起显示设置", exact: true }).click();
  await page.getByRole("button", { name: "进入阅读模式", exact: true }).click();
  await page.waitForFunction((src) => {
    const image = document.querySelector("figure.note-diagram img");
    return image?.complete && image.naturalWidth > 0 && image.src !== src;
  }, before);
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = figures.nth(6);
  await wide.getByRole("button", { name: "原始大小" }).click();
  assert.ok(
    await wide
      .locator(".note-diagram-scroll")
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  );
  await wide.getByRole("button", { name: "适应宽度" }).click();
  assert.ok(
    await wide
      .locator(".note-diagram-scroll")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
  );
  assert.ok(
    await page
      .locator(".note-table-scroll")
      .evaluate((el) => el.scrollWidth > el.clientWidth),
  );
  await page.screenshot({
    path: "test-results/markdown-mobile.png",
    fullPage: true,
  });
  assert.deepEqual(remote, []);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: tensor tables/math, Obsidian syntax, links, read-only tasks, Mermaid success/fallback, sanitization and mobile overflow",
  );
} catch (error) {
  console.error("Markdown page state", page.url(), errors);
  throw error;
} finally {
  await browser.close();
}
