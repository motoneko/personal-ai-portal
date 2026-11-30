// Include license texts for installed npm packages in the distributed board bundle.
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
const seen = new Set(),
  notices = [];
async function scan(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(root, entry.name);
    if (entry.name.startsWith("@")) {
      await scan(dir);
      continue;
    }
    let pkg;
    try {
      pkg = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
    } catch {
      continue;
    }
    const key = `${pkg.name}@${pkg.version}`;
    if (!seen.has(key)) {
      seen.add(key);
      notices.push(
        `\n${key}\nLicense: ${typeof pkg.license === "string" ? pkg.license : JSON.stringify(pkg.license || pkg.licenses || "See package source")}\n`,
      );
      for (const filename of await readdir(dir)) {
        if (
          /^(licen[sc]e|copying|notice)([._-][a-z0-9_-]+)?$/i.test(filename)
        ) {
          try {
            notices.push(await readFile(path.join(dir, filename), "utf8"));
          } catch {}
        }
      }
    }
    await scan(path.join(dir, "node_modules"));
  }
}
await scan("node_modules");
for (const name of [
  "Excalidraw-LICENSE",
  "Excalidraw-FONT-LICENSES.txt",
  "Gorilla-WebSocket-LICENSE",
])
  notices.push(`\n${name}\n` + (await readFile("docs/" + name, "utf8")));
await writeFile("web/dist/boards/licenses.txt", notices.join("\n"));
