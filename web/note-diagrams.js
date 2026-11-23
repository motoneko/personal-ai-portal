import mermaid from "mermaid";
import DOMPurify from "dompurify";
let serial = Promise.resolve();
// Mermaid has global rendering state; serialize previews. Never bind its click callbacks.
export function renderDiagram(source) {
  const run = serial.then(async () => {
    if (source.length > 30000) throw Error("图表过大，请查看源码");
    // Permit Mermaid's ordinary label line breaks/emphasis, but no embedded resources.
    const checkedSource = source.replace(
      /<br\s*\/?>|<\/?(?:b|strong|i|em)>/gi,
      "",
    );
    // Per-note initialization/CSS can change security and trigger network requests.
    if (
      /%%\s*\{|^\s*---|(?:https?:|data:|javascript:|url\s*\(|@import)|<\s*[a-z!/]/im.test(
        checkedSource,
      )
    )
      throw Error("图表自定义配置暂不支持，请查看源码");
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      themeVariables: {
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
