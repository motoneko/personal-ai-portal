import { useEffect, useLayoutEffect } from "react";

// Resolve opaque identifiers only against the authenticated vault. Never store
// file names, paragraph text, or the user's selection.
const key = "portal.notes.progress.v1";
async function digest(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
function positions() {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return Array.isArray(data)
      ? data.filter(
          (p) =>
            p &&
            typeof p.id === "string" &&
            Number.isInteger(p.index) &&
            Number.isFinite(p.y) &&
            Number.isFinite(p.offset),
        )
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

export function useResumeNote(catalog, selected, setSelected, setReading) {
  useLayoutEffect(() => {
    const prev = history.scrollRestoration;
    history.scrollRestoration = "manual";
    return () => {
      history.scrollRestoration = prev;
    };
  }, []);
  useEffect(() => {
    if (selected || !catalog.length || !crypto.subtle) return;
    const saved = positions();
    if (!saved.length) return;
    let cancelled = false;
    Promise.all(
      catalog.map(async (note) => [await digest(note.path), note.path]),
    )
      .then((entries) => {
        if (cancelled) return;
        const paths = new Map(entries);
        const last = saved.find((p) => paths.has(p.id));
        if (last) {
          setReading(last.reading === true);
          setSelected(paths.get(last.id));
        }
      })
      .catch(() => {
        /* A catalog remains usable without Web Crypto. */
      });
    return () => {
      cancelled = true;
    };
  }, [catalog, selected, setSelected, setReading]);
}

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
    y: Math.max(0, window.scrollY),
    offset: rect ? (guide - rect.top) / Math.max(1, rect.height) : 0,
  };
}

// When Sync inserts or removes paragraphs, find the same block nearby. Keep
// the work bounded even on multi-megabyte documents, and prefer the closest
// occurrence for repeated text.
function signature(id, el) {
  const text = (el.querySelector("pre") || el).textContent;
  return digest(
    [id, el.tagName, text.length, text.slice(0, 512), text.slice(-128)].join(
      "\n",
    ),
  );
}
async function locate(root, saved, stopped) {
  if (!saved.block || saved.index < 0) return saved;
  const blocks = root.children;
  const check = async (i) =>
    blocks[i] && (await signature(saved.id, blocks[i])) === saved.block;
  if (await check(saved.index)) return saved;
  for (let d = 1; d <= 512 && !stopped(); d += 32) {
    const near = [];
    for (let k = d; k < d + 32; k++)
      near.push(saved.index - k, saved.index + k);
    const results = await Promise.all(near.map(check));
    const at = results.indexOf(true);
    if (at >= 0) return { ...saved, index: near[at] };
    if (d > saved.index && d + saved.index >= blocks.length) break;
  }
  return saved;
}

function align(root, mark) {
  const rect = root.children[mark.index]?.getBoundingClientRect();
  const top = rect
    ? window.scrollY + rect.top + mark.offset * rect.height - guide
    : mark.y;
  if (Number.isFinite(top)) window.scrollTo({ top, behavior: "instant" });
}

export function keepParagraph(article) {
  const root = article.current?.querySelector(".reader-surface .markdown-note");
  if (!root) return;
  const mark = snapshot(root);
  if (mark.index >= 0)
    requestAnimationFrame(() => {
      if (root.isConnected) align(root, mark);
    });
}

export function useReadingPosition(article, path) {
  useLayoutEffect(() => {
    if (!path || !crypto.subtle) return;
    const root = article.current?.querySelector(
      ".reader-surface .markdown-note",
    );
    if (!root) return;
    let disposed = false,
      interacted = false,
      restoring = false,
      saveTimer,
      settleTimer;
    let id, mark, restoredY;
    const stopped = () => disposed || interacted;
    function restore() {
      if (!restoring || !root.isConnected) return;
      align(root, mark);
      restoredY = window.scrollY;
    }
    const observer = new ResizeObserver(restore);
    function finish() {
      restoring = false;
      observer.disconnect();
      clearTimeout(settleTimer);
    }
    function save() {
      clearTimeout(saveTimer);
      if (
        !id ||
        restoring ||
        !root.isConnected ||
        !root.getClientRects().length
      )
        return;
      let next = snapshot(root, id);
      // Returning to the header to use navigation is not a new reading point.
      if (next.index < 0 && mark?.index >= 0) next = { ...mark };
      next.reading = document.body.classList.contains("notes-reading-mode");
      if (next.index === mark?.index) next.block = mark.block;
      mark = next;
      remember(next);
      const el = root.children[next.index];
      if (!el || next.block || disposed) return;
      signature(id, el)
        .then((block) => {
          if (disposed || mark !== next || positions()[0]?.id !== id) return;
          next.block = block;
          remember(next);
        })
        .catch(() => {});
    }
    function interrupt() {
      interacted = true;
      finish();
    }
    function scroll() {
      if (restoring && Math.abs(scrollY - restoredY) < 2) return;
      if (restoring) interrupt();
      clearTimeout(saveTimer);
      saveTimer = setTimeout(save, 160);
    }
    function hide() {
      if (document.hidden) save();
    }
    const inputs = ["pointerdown", "touchstart", "wheel", "keydown"];
    for (const event of inputs)
      window.addEventListener(event, interrupt, {
        capture: true,
        passive: true,
      });
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", hide);
    async function open() {
      const value = await digest(path);
      if (disposed) return;
      const previous = positions().find((p) => p.id === value);
      const resume = previous && !location.hash && previous.y > 0;
      const found = resume ? await locate(root, previous, stopped) : previous;
      if (disposed) return;
      id = value;
      mark = found;
      if (resume && !interacted) {
        restoring = true;
        remember(mark);
        observer.observe(root);
        observer.observe(article.current);
        restore();
        document.fonts.ready.then(restore);
        settleTimer = setTimeout(finish, 5000);
      } else {
        if (
          !interacted &&
          !location.hash &&
          (article.current.getBoundingClientRect().top < 0 ||
            matchMedia("(max-width:759px)").matches)
        ) {
          article.current.scrollIntoView({
            behavior: "instant",
            block: "start",
          });
        }
        save();
      }
    }
    open().catch(finish);
    return () => {
      disposed = true;
      save();
      finish();
      for (const event of inputs)
        window.removeEventListener(event, interrupt, true);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("pagehide", save);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [article, path]);
}
