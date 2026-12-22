import { Marked } from "marked";
import markedKatex from "marked-katex-extension";
import markedFootnote from "marked-footnote";
import katex from "katex";
import "katex/dist/katex.min.css";
import DOMPurify from "dompurify";

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const anchor = (s) => "note-md-" + s.trim().toLowerCase().replace(/\s+/g, "-");
const noteURL = (path, hash = "") =>
  "/notes/?note=" +
  encodeURIComponent(path) +
  (hash ? "#" + encodeURIComponent(anchor(hash)) : "");

// Parse extensions as tokens: never rewrite Markdown inside fenced or inline code.
// Only locally generated math is rendered after the untrusted HTML is sanitized.
export function renderNote(
  content,
  currentPath,
  catalog = [],
  { inlineDiagrams = Boolean(currentPath) } = {},
) {
  const nonce = "note-" + crypto.randomUUID();
  const math = [],
    wiki = [];
  const mathExtension = markedKatex({ nonStandard: true });
  const mathRenderer = (token) => {
    const index =
      math.push({ text: token.text, display: token.displayMode }) - 1;
    return (
      `<span data-note-math="${nonce}-${index}"></span>` +
      (token.type === "blockKatex" ? "\n" : "")
    );
  };
  for (const extension of mathExtension.extensions) {
    extension.renderer = mathRenderer;
    if (extension.name === "inlineKatex") {
      const tokenize = extension.tokenizer;
      extension.tokenizer = function (src, tokens) {
        const token = tokenize.call(this, src, tokens);
        // $5 and $10 are currency, not a formula ending before a digit.
        if (token && /^\d/.test(src.slice(token.raw.length))) return;
        return token;
      };
    }
  }
  const parser = new Marked(
    { gfm: true, breaks: false },
    markedFootnote({
      description: "脚注",
      backRefLabel: "返回引用 {0}",
      prefixId: "fn-",
    }),
    mathExtension,
    {
      renderer: {
        checkbox({ checked }) {
          return `<span data-note-task="${checked ? "done" : "todo"}">${checked ? "☑" : "☐"}</span> `;
        },
        image({ text }) {
          return `<span data-note-attachment="true">[附件未同步：${escape(text || "图片")}]</span>`;
        },
      },
      extensions: [
        {
          name: "obsidianBlockComment",
          level: "block",
          tokenizer(src) {
            const m = /^%%[\s\S]*?%%(?:\n|$)/.exec(src);
            if (m) return { type: "obsidianBlockComment", raw: m[0] };
          },
          renderer: () => "",
        },
        {
          name: "obsidianComment",
          level: "inline",
          start: (src) => src.indexOf("%%"),
          tokenizer(src) {
            const m = /^%%[\s\S]*?%%/.exec(src);
            if (m) return { type: "obsidianComment", raw: m[0] };
          },
          renderer: () => "",
        },
        {
          name: "highlight",
          level: "inline",
          start: (src) => src.indexOf("=="),
          tokenizer(src) {
            const m = /^==([^\n]+?)==/.exec(src);
            if (m)
              return {
                type: "highlight",
                raw: m[0],
                tokens: this.lexer.inlineTokens(m[1]),
              };
          },
          renderer(token) {
            return `<mark>${this.parser.parseInline(token.tokens)}</mark>`;
          },
        },
        {
          name: "wiki",
          level: "inline",
          start: (src) => src.search(/!?\[\[/),
          tokenizer(src) {
            const m = /^(!?)\[\[([^\]\n]+)\]\]/.exec(src);
            if (m)
              return { type: "wiki", raw: m[0], embed: !!m[1], text: m[2] };
          },
          renderer(token) {
            const i = wiki.push(token) - 1;
            return `<span data-note-wiki="${nonce}-${i}"></span>`;
          },
        },
        {
          name: "bracketMath",
          level: "inline",
          start: (src) => src.search(/\\[\[(]/),
          tokenizer(src) {
            const m =
              /^\\\(([\s\S]*?)\\\)/.exec(src) ||
              /^\\\[([\s\S]*?)\\\]/.exec(src);
            if (m)
              return {
                type: "bracketMath",
                raw: m[0],
                text: m[1],
                displayMode: m[0].startsWith("\\["),
              };
          },
          renderer: mathRenderer,
        },
      ],
    },
  );
  let properties = "";
  const frontmatter =
    /^(?:\uFEFF)?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)\s*(?:\r?\n|$)/.exec(
      content,
    );
  if (frontmatter) {
    properties = frontmatter[1];
    content = content.slice(frontmatter[0].length);
  }
  const clean = DOMPurify.sanitize(parser.parse(content, { async: false }), {
    ALLOWED_TAGS: [
      "p",
      "br",
      "hr",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "strong",
      "em",
      "del",
      "blockquote",
      "pre",
      "code",
      "ul",
      "ol",
      "li",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "a",
      "span",
      "sup",
      "sub",
      "mark",
      "section",
      "details",
      "summary",
      "kbd",
    ],
    ALLOWED_ATTR: [
      "href",
      "title",
      "class",
      "id",
      "align",
      "start",
      "open",
      "data-note-math",
      "data-note-wiki",
      "data-note-task",
      "data-note-attachment",
    ],
    ALLOW_DATA_ATTR: false,
  });
  const doc = new DOMParser().parseFromString(clean, "text/html");
  const languages = new Map();
  for (const code of doc.querySelectorAll("pre > code"))
    languages.set(
      code,
      (
        code.className.match(/(?:^|\s)language-([\w+#.-]+)/)?.[1] || "text"
      ).slice(0, 32),
    );
  for (const el of doc.querySelectorAll("[class]")) el.removeAttribute("class");
  for (const el of doc.querySelectorAll("[id]")) el.id = anchor(el.id);
  const used = new Set([...doc.querySelectorAll("[id]")].map((el) => el.id));
  for (const h of doc.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    if (h.id) continue;
    const base = anchor(h.textContent);
    let id = base,
      n = 1;
    while (used.has(id)) id = base + "-" + n++;
    h.id = id;
    used.add(id);
  }
  // Obsidian block references are anchors, not visible body text.
  for (const el of doc.querySelectorAll("p,li")) {
    const last = el.lastChild;
    if (last?.nodeType !== 3) continue;
    const match = /\s+\^([\w-]+)\s*$/.exec(last.textContent);
    if (match) {
      el.id = anchor("^" + match[1]);
      last.textContent = last.textContent.slice(0, match.index);
    }
  }
  for (const a of doc.querySelectorAll("a")) {
    const href = a.getAttribute("href") || "";
    if (/^https?:\/\//i.test(href)) {
      a.target = "_blank";
      a.rel = "noreferrer noopener";
    } else if (href.startsWith("#")) {
      try {
        a.href =
          "#" + encodeURIComponent(anchor(decodeURIComponent(href.slice(1))));
      } catch {
        a.removeAttribute("href");
      }
    } else if (
      !href.startsWith("/") &&
      !href.includes(":") &&
      /\.md(?:#.*)?$/i.test(href)
    ) {
      try {
        const relative = new URL(
          href,
          "https://notes.invalid/" +
            currentPath.split("/").map(encodeURIComponent).join("/"),
        );
        a.href = noteURL(
          decodeURIComponent(relative.pathname.slice(1)),
          decodeURIComponent(relative.hash.slice(1)),
        );
      } catch {
        a.removeAttribute("href");
      }
    } else a.removeAttribute("href");
  }
  for (const [i, token] of wiki.entries()) {
    const el = doc.querySelector(`[data-note-wiki="${nonce}-${i}"]`);
    if (!el) continue;
    const [target, alias] = token.text.split("|");
    const hashIndex = target.indexOf("#");
    const name = (hashIndex < 0 ? target : target.slice(0, hashIndex)).trim();
    const hash = hashIndex < 0 ? "" : target.slice(hashIndex + 1);
    const label = alias || target;
    if (
      token.embed &&
      /\.(?:png|jpe?g|gif|webp|svg|pdf|mp[34]|wav|webm)(?:$)/i.test(name)
    ) {
      el.textContent = `[附件未同步：${label}]`;
      el.className = "note-attachment";
      continue;
    }
    const wanted = name.replace(/\.md$/i, "") + ".md";
    const folder = currentPath.slice(0, currentPath.lastIndexOf("/") + 1);
    let path = !name
      ? currentPath
      : catalog.find((n) => n.path === folder + wanted)?.path ||
        catalog.find((n) => n.path === wanted)?.path;
    if (!path) {
      const matches = catalog.filter(
        (n) => n.path.endsWith("/" + wanted) || n.path === wanted,
      );
      if (matches.length === 1) path = matches[0].path;
    }
    if (!path) {
      el.textContent = label;
      el.className = "note-unresolved";
      el.title = "笔记不存在或同名，无法确定目标";
      continue;
    }
    const a = doc.createElement("a");
    a.textContent = (token.embed ? "嵌入笔记：" : "") + label;
    a.href =
      path === currentPath && hash
        ? "#" + encodeURIComponent(anchor(hash))
        : noteURL(path, hash);
    el.replaceWith(a);
  }
  for (const el of doc.querySelectorAll("[data-note-task]")) {
    el.className = "note-task";
    el.setAttribute("role", "img");
    el.setAttribute(
      "aria-label",
      el.dataset.noteTask === "done" ? "已完成" : "未完成",
    );
  }
  for (const el of doc.querySelectorAll("[data-note-attachment]"))
    el.className = "note-attachment";
  for (const quote of doc.querySelectorAll("blockquote")) {
    const first = quote.firstElementChild;
    if (first?.tagName !== "P" || first.firstChild?.nodeType !== 3) continue;
    const m = /^\[!([\w-]+)\]([+-])?\s*([^\n]*)(?:\n|$)/.exec(
      first.firstChild.textContent,
    );
    if (!m) continue;
    first.firstChild.textContent = first.firstChild.textContent.slice(
      m[0].length,
    );
    const box = doc.createElement(m[2] ? "details" : "aside");
    box.className = "note-callout";
    box.dataset.kind = m[1].toLowerCase();
    if (m[2] === "+") box.open = true;
    const title = doc.createElement(m[2] ? "summary" : "strong");
    title.textContent = m[3] || m[1];
    box.append(title);
    while (quote.firstChild) box.append(quote.firstChild);
    quote.replaceWith(box);
  }
  for (const [i, item] of math.entries()) {
    const el = doc.querySelector(`[data-note-math="${nonce}-${i}"]`);
    if (!el) continue;
    el.className = item.display ? "note-math note-math-display" : "note-math";
    try {
      if (item.text.length > 16000) throw Error("formula too long");
      el.innerHTML = katex.renderToString(item.text, {
        displayMode: item.display,
        throwOnError: true,
        trust: false,
        strict: "ignore",
        maxExpand: 500,
        maxSize: 20,
        output: "htmlAndMathml",
      });
    } catch {
      el.className += " note-math-error";
      el.textContent =
        (item.display ? "$$" : "$") + item.text + (item.display ? "$$" : "$");
      el.title = "此公式暂无法排版，保留原文";
    }
    el.removeAttribute("data-note-math");
  }
  const blocks = [];
  for (const [code, language] of languages) {
    const pre = code.parentElement,
      frame = doc.createElement("figure"),
      toolbar = doc.createElement("figcaption"),
      label = doc.createElement("span"),
      slot = doc.createElement("span");
    frame.className = "note-code-block";
    label.textContent = language;
    slot.dataset.codeSlot = String(blocks.length);
    toolbar.append(label, slot);
    pre.replaceWith(frame);
    const diagram = language.toLowerCase() === "mermaid";
    blocks.push({ code: code.textContent, language });
    // Notes render diagrams inline. Chat keeps its opt-in preview below the code.
    if (diagram && inlineDiagrams) {
      frame.classList.add("note-diagram");
      frame.dataset.diagramSlot = slot.dataset.codeSlot;
      continue;
    }
    frame.append(toolbar, pre);
    pre.tabIndex = 0;
    pre.setAttribute("aria-label", language + " 代码");
    if (diagram) {
      const preview = doc.createElement("div");
      preview.dataset.diagramSlot = String(blocks.length - 1);
      frame.append(preview);
    }
  }
  for (const table of doc.querySelectorAll("table")) {
    const frame = doc.createElement("div");
    frame.className = "note-table-scroll";
    frame.tabIndex = 0;
    frame.setAttribute("role", "region");
    frame.setAttribute("aria-label", "表格，可横向滚动");
    table.replaceWith(frame);
    frame.append(table);
  }
  if (properties) {
    const box = doc.createElement("details");
    box.className = "note-properties";
    const title = doc.createElement("summary");
    title.textContent = "笔记属性（YAML）";
    const pre = doc.createElement("pre");
    pre.textContent = properties;
    box.append(title, pre);
    doc.body.prepend(box);
  }
  return { html: doc.body.innerHTML, blocks };
}
