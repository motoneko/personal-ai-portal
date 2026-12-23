import React, { useLayoutEffect, useRef, useState } from "react";

const clamp = (value, min, max) =>
  Math.max(min, Math.min(max, Math.round(value)));
function viewport() {
  const view = window.visualViewport;
  return {
    w: Math.floor(view?.width ?? innerWidth),
    h: Math.floor(view?.height ?? innerHeight),
    x: view?.offsetLeft ?? 0,
    y: view?.offsetTop ?? 0,
  };
}

export default function useWebWindow(dialog, onReflow) {
  const [view, setView] = useState(viewport);
  const [rect, setRect] = useState({});
  const [full, setFull] = useState(false);
  const [side, setSide] = useState(false);
  const gesture = useRef(null);
  useLayoutEffect(() => {
    const changed = () => setView(viewport());
    const vv = window.visualViewport;
    window.addEventListener("resize", changed);
    vv?.addEventListener("resize", changed);
    vv?.addEventListener("scroll", changed);
    return () => {
      window.removeEventListener("resize", changed);
      vv?.removeEventListener("resize", changed);
      vv?.removeEventListener("scroll", changed);
    };
  }, []);

  const canSplit = view.w >= 960 && !full;
  const split = canSplit && side;
  const pad = view.w < 760 ? 6 : 12;
  const maxW = Math.max(1, view.w - 2 * pad),
    maxH = Math.max(1, view.h - 2 * pad);
  const minW = Math.min(maxW, 340),
    minH = Math.min(maxH, 320);
  const w = clamp(
    rect.w ??
      (view.w < 760 ? maxW : Math.min(1100, Math.max(860, view.w * 0.6))),
    minW,
    maxW,
  );
  const h = clamp(
    rect.h ?? Math.min(930, view.h * (view.w < 760 ? 0.82 : 0.86)),
    minH,
    maxH,
  );
  let box = {
    x: clamp(rect.x ?? view.w - w - 36, pad, view.w - w - pad),
    y: clamp(rect.y ?? (view.h - h) / 2, pad, view.h - h - pad),
    w,
    h,
  };
  if (split)
    box = {
      x: Math.ceil(view.w / 2) + 6,
      y: pad,
      w: Math.floor(view.w / 2) - 6 - pad,
      h: maxH,
    };
  if (full) box = { x: 0, y: 0, w: view.w, h: view.h };

  function float(next) {
    if (split) onReflow();
    setSide(false);
    setRect(next);
  }
  function start(e, edge = "move") {
    if (
      full ||
      !e.isPrimary ||
      e.button !== 0 ||
      gesture.current ||
      e.target.closest("button,input,form,a,select")
    )
      return;
    e.preventDefault();
    dialog.current.setPointerCapture(e.pointerId);
    gesture.current = {
      id: e.pointerId,
      edge,
      box,
      cx: e.clientX,
      cy: e.clientY,
    };
  }
  function move(e) {
    const g = gesture.current;
    if (!g || g.id !== e.pointerId) return;
    const dx = e.clientX - g.cx,
      dy = e.clientY - g.cy;
    const { edge, box: b } = g;
    if (Math.abs(dx) + Math.abs(dy) < 3 && !g.moved) return;
    g.moved = true;
    if (edge === "move") {
      float({
        ...b,
        x: clamp(b.x + dx, pad, view.w - b.w - pad),
        y: clamp(b.y + dy, pad, view.h - b.h - pad),
      });
    } else {
      const next = { ...b };
      if (edge.includes("w")) {
        next.w = clamp(b.w - dx, minW, b.x + b.w - pad);
        next.x = b.x + b.w - next.w;
      }
      if (edge.includes("e"))
        next.w = clamp(b.w + dx, minW, view.w - b.x - pad);
      if (edge.includes("n")) {
        next.h = clamp(b.h - dy, minH, b.y + b.h - pad);
        next.y = b.y + b.h - next.h;
      }
      if (edge.includes("s"))
        next.h = clamp(b.h + dy, minH, view.h - b.y - pad);
      float(next);
    }
  }
  function end(e) {
    if (gesture.current?.id === e.pointerId) gesture.current = null;
  }
  function keys(e) {
    const delta = {
      ArrowLeft: [-16, 0],
      ArrowRight: [16, 0],
      ArrowUp: [0, -16],
      ArrowDown: [0, 16],
    }[e.key];
    if (!delta || full) return;
    e.preventDefault();
    float({
      ...box,
      x: clamp(box.x + delta[0], pad, view.w - box.w - pad),
      y: clamp(box.y + delta[1], pad, view.h - box.h - pad),
    });
  }
  return {
    full,
    split,
    canSplit,
    toggleFull() {
      if (side) onReflow();
      setFull(!full);
    },
    toggleSplit() {
      onReflow();
      setSide(!side);
    },
    title: { onPointerDown: (e) => start(e) },
    keys,
    props: {
      "data-full": full,
      "data-split": split,
      style: {
        left: view.x + box.x,
        top: view.y + box.y,
        width: box.w,
        height: box.h,
      },
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: end,
      onLostPointerCapture: end,
    },
    handles:
      !full &&
      ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((edge) => (
        <span
          key={edge}
          className="note-window-handle web-window-edge"
          style={{ cursor: edge + "-resize" }}
          data-edge={edge}
          aria-hidden="true"
          onPointerDown={(e) => start(e, edge)}
        />
      )),
  };
}
