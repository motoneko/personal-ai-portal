import { useEffect, useLayoutEffect } from "react";

// Keep note names and text out of browser storage. Resolve the last document
// only against the catalog returned to this authenticated page.
const key = "portal.notes.progress.v1";
async function noteID(path) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(path),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function positions() {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data)
      ? data.filter((p) => p && typeof p.id === "string")
      : [];
  } catch {
    return [];
  }
}
function remember(position) {
  try {
    const next = [
      position,
      ...positions().filter((p) => p.id !== position.id),
    ].slice(0, 100);
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* Reader still works with storage disabled. */
  }
}

export function useResumeNote(catalog, selected, setSelected) {
  useEffect(() => {
    if (selected || !catalog.length || !crypto.subtle) return;
    const last = positions()[0];
    if (!last) return;
    let cancelled = false;
    Promise.all(catalog.map((note) => noteID(note.path))).then((ids) => {
      if (cancelled) return;
      const found = catalog[ids.indexOf(last.id)];
      if (found) setSelected(found.path);
    });
    return () => {
      cancelled = true;
    };
  }, [catalog, selected, setSelected]);
}

// The first paragraph under the reading controls is a more stable anchor than
// document scrollY when fonts, diagrams, window size or side panels change.
const guide = 100;
function snapshot(root, id) {
  const blocks = root.children;
  let lo = 0,
    hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid].getBoundingClientRect().top <= guide) lo = mid + 1;
    else hi = mid;
  }
  const index = lo - 1;
  const rect = blocks[index]?.getBoundingClientRect();
  return {
    id,
    index,
    y: window.scrollY,
    offset: rect ? (guide - rect.top) / Math.max(1, rect.height) : 0,
  };
}

export function useReadingPosition(article, path) {
  useLayoutEffect(() => {
    if (!path || !crypto.subtle) return;
    const root = article.current?.querySelector(
      ".reader-surface .markdown-note",
    );
    if (!root) return;
    let disposed = false,
      id,
      saveTimer,
      settleTimer,
      restoring = false;
    const observer = new ResizeObserver(restore);
    let previous;
    function restore() {
      if (!restoring || !root.isConnected) return;
      const rect = root.children[previous.index]?.getBoundingClientRect();
      const top =
        rect && previous.y > 0
          ? window.scrollY + rect.top + previous.offset * rect.height - guide
          : previous.y;
      if (Number.isFinite(top)) window.scrollTo({ top, behavior: "instant" });
    }
    function finish() {
      restoring = false;
      observer.disconnect();
      clearTimeout(settleTimer);
    }
    function save() {
      clearTimeout(saveTimer);
      if (id && !restoring && root.isConnected) remember(snapshot(root, id));
    }
    function scroll() {
      clearTimeout(saveTimer);
      if (!restoring) saveTimer = setTimeout(save, 160);
    }
    const inputs = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const event of inputs)
      window.addEventListener(event, finish, { capture: true, passive: true });
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", save);
    noteID(path).then((value) => {
      if (disposed) return;
      id = value;
      previous = positions().find((p) => p.id === id);
      if (previous && !location.hash && previous.y > 0) {
        restoring = true;
        remember(previous);
        observer.observe(root);
        observer.observe(article.current);
        restore();
        document.fonts.ready.then(restore);
        settleTimer = setTimeout(finish, 5000);
      } else {
        if (
          !location.hash &&
          (article.current.getBoundingClientRect().top < 0 ||
            matchMedia("(max-width:759px)").matches)
        )
          article.current.scrollIntoView({
            behavior: "instant",
            block: "start",
          });
        save();
      }
    });
    return () => {
      disposed = true;
      save();
      finish();
      for (const event of inputs)
        window.removeEventListener(event, finish, true);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", save);
    };
  }, [article, path]);
}
