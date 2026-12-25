import React, {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useId,
} from "react";
import { inMenuCone } from "./claude-menu-aim.mjs";
import "./claude-menu.css";

export function MenuIcon({ kind }) {
  const paths = {
    copy: "M9 9h10v11H9z M5 15H3V3h11v2",
    paste: "M8 5H5v16h14V5h-3 M9 3h6v5H9z",
    translate:
      "M2 5h12 M8 2v3 M12 5c-1 5-4 9-10 12 M5 9c1 2 3 4 6 6 M12 21l5-12 5 12 M14 17h6",
    select: "M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M8 12l3 3 5-6",
    history: "M4 5v5h5 M4 10a8 8 0 1 1 0 5 M12 7v5l3 2",
    terminal: "M4 6l5 6-5 6 M12 18h8",
    chevron: "M9 5l7 7-7 7",
    close: "M6 6l12 12 M18 6L6 18",
  };
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[kind] || paths.terminal} />
    </svg>
  );
}
export function MenuItem({ children, icon, hint, danger, ...props }) {
  return (
    <button
      type="button"
      className={"claude-menu-item" + (danger ? " is-danger" : "")}
      {...props}
    >
      {icon && <MenuIcon kind={icon} />}
      <span>{children}</span>
      {hint && <kbd aria-hidden="true">{hint}</kbd>}
    </button>
  );
}
export function MenuGroups({ groups }) {
  const [active, setActive] = useState(null),
    [layout, setLayout] = useState(null),
    [compact, setCompact] = useState(() => innerWidth < 640);
  const root = useRef(),
    panel = useRef(),
    triggers = useRef({}),
    origin = useRef(null),
    timer = useRef(),
    pending = useRef(null),
    focusPanel = useRef(false);
  const id = useId();
  function cancel() {
    clearTimeout(timer.current);
    pending.current = null;
  }
  function activate(key) {
    cancel();
    setActive(key);
  }
  useEffect(() => () => cancel(), []);
  useEffect(() => {
    const resize = () => {
      cancel();
      setCompact(innerWidth < 640);
      setLayout(null);
    };
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => {
    if (!active || !panel.current) return;
    if (focusPanel.current && (compact || layout)) {
      panel.current.querySelector("button:not(:disabled)")?.focus();
      focusPanel.current = false;
    }
    if (compact) return;
    const parent = root.current
        .closest(".claude-copy-menu")
        .getBoundingClientRect(),
      row = triggers.current[active].getBoundingClientRect(),
      box = panel.current.getBoundingClientRect();
    const side = parent.right + box.width + 14 <= innerWidth ? "right" : "left";
    const next = {
      side,
      left: Math.max(
        8,
        Math.min(
          side === "right" ? parent.right + 6 : parent.left - box.width - 6,
          innerWidth - box.width - 8,
        ),
      ),
      top: Math.max(8, Math.min(row.top - 6, innerHeight - box.height - 8)),
    };
    if (!layout || Object.keys(next).some((k) => next[k] !== layout[k]))
      setLayout(next);
  });
  useEffect(() => {
    if (!active || compact) return;
    const move = (e) => {
      const key = pending.current;
      if (!key) return;
      if (panel.current?.contains(e.target)) {
        cancel();
        return;
      }
      if (
        !inMenuCone(
          origin.current,
          { x: e.clientX, y: e.clientY },
          panel.current?.getBoundingClientRect(),
          layout?.side,
        )
      )
        activate(key);
    };
    document.addEventListener("pointermove", move);
    return () => document.removeEventListener("pointermove", move);
  }, [active, compact, layout]);
  function enter(key, e) {
    if (compact || e.pointerType !== "mouse") return;
    if (key === active) {
      cancel();
      return;
    }
    if (
      active &&
      inMenuCone(
        origin.current,
        { x: e.clientX, y: e.clientY },
        panel.current?.getBoundingClientRect(),
        layout?.side,
      )
    ) {
      cancel();
      pending.current = key;
      timer.current = setTimeout(() => activate(key), 350);
    } else activate(key);
  }
  const content = (group) => (
    <div
      ref={panel}
      id={id + "-" + group.key}
      className={"claude-menu-submenu" + (compact ? " is-inline" : "")}
      data-side={layout?.side}
      style={
        compact
          ? undefined
          : {
              left: layout?.left ?? 0,
              top: layout?.top ?? 0,
              visibility: layout ? "visible" : "hidden",
            }
      }
      aria-label={group.label}
      onPointerEnter={cancel}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          activate(null);
          triggers.current[group.key]?.focus();
        }
      }}
    >
      {!compact && <div className="claude-menu-caption">{group.label}</div>}
      {group.content}
    </div>
  );
  return (
    <div
      ref={root}
      className="claude-menu-groups"
      data-compact={compact}
      data-side={layout?.side}
    >
      {groups.map((group) => (
        <div className="claude-menu-group" key={group.key}>
          <button
            type="button"
            className="claude-menu-item claude-menu-trigger"
            ref={(el) => (triggers.current[group.key] = el)}
            aria-expanded={active === group.key}
            aria-controls={
              active === group.key ? id + "-" + group.key : undefined
            }
            onPointerEnter={(e) => enter(group.key, e)}
            onPointerMove={(e) => {
              if (active === group.key && !pending.current)
                origin.current = { x: e.clientX, y: e.clientY };
            }}
            onClick={(e) =>
              activate(
                (compact || e.detail === 0) && active === group.key
                  ? null
                  : group.key,
              )
            }
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") {
                e.preventDefault();
                if (active === group.key)
                  panel.current
                    ?.querySelector("button:not(:disabled)")
                    ?.focus();
                else {
                  focusPanel.current = true;
                  activate(group.key);
                }
              }
            }}
          >
            <MenuIcon kind={group.icon} />
            <span>{group.label}</span>
            <span className="claude-menu-chevron">
              <MenuIcon kind="chevron" />
            </span>
          </button>
          {active === group.key && content(group)}
        </div>
      ))}
    </div>
  );
}
