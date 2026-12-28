import { copyFile, readdir } from "node:fs/promises";
const base = "node_modules/pdfjs-dist/";
const dist = "web/dist/";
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
