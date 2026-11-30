import { build } from "esbuild";
import { cp, mkdir, readFile } from "node:fs/promises";
const out = "web/dist/boards";
await mkdir(out, { recursive: true });
let localFontSources = 0;
await build({
  entryPoints: ["web/board.jsx"],
  bundle: true,
  minify: true,
  format: "esm",
  splitting: true,
  outdir: out,
  conditions: ["production"],
  plugins: [
    {
      name: "self-hosted-excalidraw-fonts",
      setup(build) {
        build.onLoad(
          {
            filter:
              /[/\\]@excalidraw[/\\]excalidraw[/\\]dist[/\\]prod[/\\]chunk-.*\.js$/,
          },
          async (args) => {
            const original = await readFile(args.path, "utf8");
            const contents = original.replace(
              /return (\w+)\.push\(new URL\((\w+),(\w+)\.ASSETS_FALLBACK_URL\)\),\1/g,
              (_, sources) => {
                localFontSources++;
                return `return ${sources}`;
              },
            );
            return { contents, loader: "js" };
          },
        );
      },
    },
  ],
  define: { "process.env.NODE_ENV": '"production"' },
  loader: {
    ".woff2": "file",
    ".woff": "file",
    ".ttf": "file",
    ".svg": "file",
    ".png": "file",
  },
});
if (localFontSources !== 1)
  throw Error(
    "Excalidraw font source changed; review self-hosting transform before upgrading",
  );
await cp("web/board-loader.js", `${out}/board-loader.js`);
await cp(
  "node_modules/@excalidraw/excalidraw/dist/prod/fonts",
  `${out}/fonts`,
  { recursive: true },
);

await import("./board-notices.mjs");
