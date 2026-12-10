import { useLayoutEffect, useRef, useState } from "react";

// Keep the portal host and xterm DOM stable while moving it between the page
// and the viewport. Changing presentation must never recreate the terminal.
export function useTerminalFullscreen() {
  const anchor = useRef(),
    active = useRef(false),
    previous = useRef(null);
  const [host] = useState(() => {
    const node = document.createElement("div");
    node.className = "claude-terminal-mount";
    return node;
  });
  const [full, setFull] = useState(false);
  const [mode, setMode] = useState("native");
  const native = useRef(false);
  function leave() {
    if (!active.current) return;
    active.current = false;
    native.current = false;
    host.classList.remove("is-terminal-fullscreen");
    anchor.current?.appendChild(host);
    if (anchor.current) anchor.current.style.minHeight = "";
    document.documentElement.classList.remove("claude-terminal-focused");
    if (previous.current) {
      previous.current.app.inert = previous.current.inert;
      window.scrollTo(previous.current.x, previous.current.y);
    }
    setFull(false);
    host
      .querySelector(
        `[data-terminal-fullscreen="${previous.current?.mode || "native"}"]`,
      )
      ?.focus({ preventScroll: true });
  }
  function toggle(requestedMode = "native") {
    if (active.current) {
      if (document.fullscreenElement === host)
        void document.exitFullscreen().catch(() => {});
      leave();
      return;
    }
    const app = document.getElementById("app");
    previous.current = {
      app,
      inert: app.inert,
      x: scrollX,
      y: scrollY,
      mode: requestedMode,
    };
    anchor.current.style.minHeight = host.getBoundingClientRect().height + "px";
    document.body.appendChild(host);
    app.inert = true;
    active.current = true;
    host.classList.add("is-terminal-fullscreen");
    document.documentElement.classList.add("claude-terminal-focused");
    setMode(requestedMode);
    setFull(true);
    // iPhone and browsers denying native fullscreen keep viewport fullscreen.
    if (
      requestedMode === "native" &&
      document.fullscreenEnabled &&
      host.requestFullscreen
    )
      void host.requestFullscreen().catch(() => {});
  }
  useLayoutEffect(() => {
    anchor.current.appendChild(host);
    const changed = () => {
      if (document.fullscreenElement === host) native.current = true;
      else if (native.current) leave();
    };
    const viewport = () => {
      const v = window.visualViewport;
      host.style.setProperty(
        "--terminal-height",
        (v?.height || innerHeight) + "px",
      );
      host.style.setProperty(
        "--terminal-width",
        (v?.width || innerWidth) + "px",
      );
      host.style.setProperty("--terminal-top", (v?.offsetTop || 0) + "px");
      host.style.setProperty("--terminal-left", (v?.offsetLeft || 0) + "px");
    };
    const escape = (event) => {
      if (
        active.current &&
        event.key === "Escape" &&
        !event.target.closest("input, textarea, select")
      ) {
        if (document.fullscreenElement === host)
          void document.exitFullscreen().catch(() => {});
        leave();
      }
    };
    viewport();
    document.addEventListener("fullscreenchange", changed);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("resize", viewport);
    window.visualViewport?.addEventListener("scroll", viewport);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", viewport);
      window.visualViewport?.removeEventListener("resize", viewport);
      window.visualViewport?.removeEventListener("scroll", viewport);
      if (document.fullscreenElement === host)
        void document.exitFullscreen().catch(() => {});
      if (active.current && previous.current)
        previous.current.app.inert = previous.current.inert;
      active.current = false;
      document.documentElement.classList.remove("claude-terminal-focused");
      host.remove();
    };
  }, [host]);
  return { anchor, host, full, mode, toggle };
}
