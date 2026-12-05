// KaTeX exposes the original source in its MathML annotation. Never use its
// duplicated accessibility/visual text as mathematical context.
export function formulaText(element) {
  const source = element.querySelector(
    'annotation[encoding="application/x-tex"]',
  )?.textContent;
  if (source == null) return element.textContent || ""; // unrenderable math keeps literal source
  const delimiter = element.classList.contains("note-math-display")
    ? "$$"
    : "$";
  return delimiter + source + delimiter;
}
export function selectedNoteText(surface, selection) {
  if (
    !selection ||
    selection.isCollapsed ||
    !selection.rangeCount ||
    !surface.contains(selection.anchorNode) ||
    !surface.contains(selection.focusNode)
  )
    return "";
  const range = selection.getRangeAt(0).cloneRange();
  const formulas = [...surface.querySelectorAll(".note-math")].filter((el) =>
    range.intersectsNode(el),
  );
  if (!formulas.length) return selection.toString().trim();
  // A visual selection can start/end deep inside a superscript or a matrix cell.
  // Expand those boundaries to include the complete expression and its source.
  for (const el of formulas) {
    if (el.contains(range.startContainer)) range.setStartBefore(el);
    if (el.contains(range.endContainer)) range.setEndAfter(el);
  }
  const fragment = range.cloneContents();
  for (const el of fragment.querySelectorAll(".note-math"))
    el.replaceWith(document.createTextNode(formulaText(el)));
  for (const el of fragment.querySelectorAll("br"))
    el.replaceWith(document.createTextNode("\n"));
  for (const el of fragment.querySelectorAll(
    "p,div,pre,li,tr,h1,h2,h3,h4,blockquote",
  ))
    el.append(document.createTextNode("\n"));
  for (const el of fragment.querySelectorAll("td,th"))
    el.append(document.createTextNode("\t"));
  return fragment.textContent.trim();
}
