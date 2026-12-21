import mermaid from "mermaid";
import DOMPurify from "dompurify";
let serial = Promise.resolve();
// Mermaid has global rendering state; serialize previews. Never bind its click callbacks.
export function renderDiagram(source, { dark = false, signal } = {}) {
  const run = serial.then(async () => {
    signal?.throwIfAborted();
    if (source.length > 30000) throw Error("图表过大，请查看源码");
    // Sequence messages may contain placeholders such as <token>.
    // Encode them as Mermaid character entities instead of rendering markup.
    const sequence = /^\s*sequenceDiagram\b/.test(source);
    if (sequence) {
      source = source.replace(
        /^([^:\n]+->>?.*?:)(.*)$/gm,
        (_, prefix, message) =>
          prefix +
          message.replace(/<([\w-]+)>/g, (raw, name) =>
            /^(br|b|strong|i|em)$/i.test(name) ? raw : `#60;${name}#62;`,
          ),
      );
    }
    let checkedSource = source.replace(
      /<br\s*\/?>|<\/?(?:b|strong|i|em)>/gi,
      "",
    );
    // An actor named HTTP followed by a message delimiter isn't a URL.
    if (sequence)
      checkedSource = checkedSource.replace(/(->>?)https?:(?=[ \t])/gi, "$1:");
    if (
      /%%\s*\{|^\s*---|https?:|data:|javascript:|url\s*\(|@import/im.test(
        checkedSource,
      )
    )
      throw Error("图表自定义配置暂不支持，请查看源码");
    // Class stereotypes can include paths. Only exempt the paired delimiters
    // at the start of a class member, never tags in arbitrary labels.
    if (/^\s*classDiagram(?:-v2)?\b/.test(source))
      checkedSource = checkedSource.replace(
        /(^[ \t]*|\{[ \t]*)<<(?!\s*(?:img|iframe|script|style|svg|object|link|embed)\b)[\p{L}\p{N}_ .+,:：/=-]+>>/gimu,
        "$1",
      );
    if (/<\s*[a-z!/]/i.test(checkedSource))
      throw Error("图表嵌入内容暂不支持，请查看源码");
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: dark
        ? {
            darkMode: true,
            background: "#2b2924",
            primaryColor: "#39483a",
            primaryTextColor: "#f3ead9",
            primaryBorderColor: "#9ec69c",
            secondaryColor: "#514337",
            tertiaryColor: "#413b33",
            lineColor: "#d4c8ac",
            textColor: "#f3ead9",
            actorTextColor: "#f3ead9",
            signalTextColor: "#f3ead9",
            signalColor: "#d4c8ac",
            actorLineColor: "#d4c8ac",
          }
        : {
            primaryColor: "#f3eee2",
            primaryTextColor: "#514537",
            primaryBorderColor: "#bfae96",
            lineColor: "#8b7358",
            secondaryColor: "#e6f2df",
            tertiaryColor: "#f7f3df",
          },
      fontFamily: "sans-serif",
      maxTextSize: 30000,
      maxEdges: 200,
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      secure: [
        "securityLevel",
        "startOnLoad",
        "maxTextSize",
        "maxEdges",
        "htmlLabels",
        "themeCSS",
      ],
    });
    const id = "note-diagram-" + crypto.randomUUID();
    try {
      const { svg } = await mermaid.render(id, source);
      signal?.throwIfAborted();
      const clean = DOMPurify.sanitize(svg, {
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ["foreignObject", "script", "image", "a"],
        FORBID_ATTR: ["href", "xlink:href"],
      });
      // Render as an image, not active inline SVG; SVG image mode cannot execute scripts.
      const doc = new DOMParser().parseFromString(clean, "image/svg+xml");
      const root = doc.documentElement,
        box = root.getAttribute("viewBox")?.split(/[ ,]+/).map(Number);
      if (
        box?.length === 4 &&
        box.every(Number.isFinite) &&
        box[2] > 0 &&
        box[3] > 0
      ) {
        root.setAttribute("width", String(box[2]));
        root.setAttribute("height", String(box[3]));
      }
      return (
        "data:image/svg+xml;charset=utf-8," +
        encodeURIComponent(new XMLSerializer().serializeToString(root))
      );
    } finally {
      document.getElementById(id)?.remove();
      document.getElementById("d" + id)?.remove();
    }
  });
  serial = run.catch(() => {});
  return run;
}
