import { readFile, writeFile, copyFile } from "node:fs/promises";
// Animal Island 4.0.1 still hardcodes some component colors. Generate a color-only
// token bridge from its installed CSS; preserve every shape, spacing and motion rule.
const source = await readFile(
  "node_modules/animal-island-ui/dist/index.css",
  "utf8",
);
const palette = new Map();
function colors(values, token) {
  for (const value of values.split(" "))
    palette.set(value, `var(--animal-${token})`);
}
colors("#f7f3df #f8f8f0 #faf8f2 #fdf3e3 #f5f5f0", "bg-color");
colors(
  "#fff #ffffff #fffdf7 #fffdf4 #fffbe7 #ffeea0 #f0e8d8 #ece8dc #f0ece2 #e9ddc6 #fffdf7e0",
  "bg-color-secondary",
);
colors(
  "#725d42 #794f27 #794f3f #807359 #3d5a1a #8a4a2a #8f734f #8b7355",
  "text-color",
);
colors(
  "#8a7b66 #a09080 #9f927d #807d75 #a0936e #a89878 #c4b89e",
  "text-color-secondary",
);
colors(
  "#e8dcc8 #d4c9b4 #d4c4a8 #e8e2d6 #bdaea0 #c8bba3 #e4dcc9 #dcd8d1",
  "border-color",
);
colors(
  "#e6f9f6 #e8faf5 #bfe3bf #82d5bb #8ac68a #e8f5e8 #d1da49 #f5f8e0",
  "primary-color-bg",
);
colors(
  "#f7cd67 #ecdf52 #fff8e0 #fffde8 #f5f0e0 #9a835a #ffeea0 #ffd54f",
  "warning-color-bg",
);
colors("#ffb400 #ffcc00 #fc0 #ffc107", "warning-color-bg");
colors(
  "#f8a6b2 #fc736d #fde4e8 #ffe8e8 #fff0e8 #e59266 #e18c6f",
  "error-color-bg",
);
colors("#889df0 #b77dee #e8edff #f0e8ff", "bg-color-secondary");
const rules = [];
colors("#f5f0e6 #efebe9", "bg-color-secondary");
colors("#fce4ec #ffebee #fff3e0 #fbe9e7", "error-color-bg");
colors("#e0f2f1 #e8f5e9 #f1f8e9", "primary-color-bg");
colors("#f3e5f5 #e6f0ff", "bg-color-secondary");
colors("#fff8e1 #f9fbe7", "warning-color-bg");
colors("#c2185b #c62828 #e65100 #bf360c", "error-color");
colors("#00695c #2e7d32 #558b2f #1565c0 #7b1fa2", "primary-color");
colors("#f9a825 #827717", "warning-color");
colors("#4e342e", "text-color");
for (const [, rawSelector, body] of source.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const selector = rawSelector.trim();
  if (!selector.startsWith(".animal-") || selector.includes("@")) continue;
  const declarations = [];
  for (const declaration of body.split(";")) {
    if (
      !/^(?:color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|box-shadow|fill|stroke|caret-color|outline(?:-color)?):/.test(
        declaration,
      )
    )
      continue;
    const property = declaration.slice(0, declaration.indexOf(":"));
    const value = declaration.replace(/#[0-9a-fA-F]{3,8}\b/g, (hex) => {
      // White text on accent components must stay readable, not become a surface.
      if (
        property === "color" &&
        ["#fff", "#ffffff"].includes(hex.toLowerCase())
      )
        return "var(--animal-text-color)";
      if (
        property === "color" &&
        ["#ffb400", "#ffcc00", "#fc0", "#ffc107"].includes(hex.toLowerCase())
      )
        return "var(--animal-warning-color)";
      if (
        /^(?:border|outline|box-shadow)/.test(property) &&
        hex.toLowerCase() === "#c4b89e"
      )
        return "var(--animal-border-color)";
      return palette.get(hex.toLowerCase()) || hex;
    });
    if (value !== declaration) declarations.push(value);
  }
  if (declarations.length)
    rules.push(
      `${selector
        .split(",")
        .map((part) => `:root[data-portal-theme="dark"] ${part.trim()}`)
        .join(",")} {${declarations.join(";")}}`,
    );
}
if (rules.length < 30)
  throw Error("Review Animal Island theme bridge after library changes");
await writeFile(
  "web/dist/theme.css",
  (await readFile("web/theme.css", "utf8")) + "\n" + rules.join("\n"),
);
await copyFile("web/theme.js", "web/dist/theme.js");
await copyFile("web/workspace-theme.css", "web/dist/workspace-theme.css");
