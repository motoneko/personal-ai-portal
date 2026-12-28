import { copyFile, readdir, writeFile } from "node:fs/promises";
import characters from "opencc-js/dict/TSCharacters";
const base = "node_modules/pdfjs-dist/";
const dist = "web/dist/";
// The Go catalog index folds both the search term and the candidate title.
// Only the single-character table is needed, with no dictionary JS on mobile.
await writeFile(dist + "book-opencc-characters.txt", characters);
for (const name of [
  "LICENSE",
  "LICENSES/Apache-2.0.txt",
  "THIRD_PARTY_LICENSES.md",
]) {
  await copyFile(
    "node_modules/opencc-js/" + name,
    dist + "book-opencc-" + name.replace("/", "-"),
  );
}
// Keep the PDF engine and worker outside the main entry point, under the
// existing authenticated, flat asset route. Both files ship with the same build.
for (const name of ["pdf", "pdf.worker"]) {
  await copyFile(
    base + "legacy/build/" + name + ".min.mjs",
    dist + "book-" + name + ".js",
  );
}
await copyFile(base + "LICENSE", dist + "book-pdf-LICENSE.txt");
for (const dir of ["cmaps", "standard_fonts"]) {
  for (const name of await readdir(base + dir)) {
    await copyFile(base + dir + "/" + name, dist + "book-" + dir + "-" + name);
  }
}
