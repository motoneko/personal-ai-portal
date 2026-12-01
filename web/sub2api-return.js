// Owned by the portal proxy, outside the upstream SPA's render root.
(() => {
  if (document.getElementById("qizhan-return-home")) return;
  const host = document.createElement("div");
  host.id = "qizhan-return-home";
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; position: fixed !important; left: max(16px, env(safe-area-inset-left)); bottom: max(16px, env(safe-area-inset-bottom)); z-index: 2147483647; }
    a { display: inline-flex; align-items: center; gap: 8px; box-sizing: border-box; min-height: 44px; padding: 10px 16px; border: 1px solid #d8d6c6; border-radius: 24px; background: #fbf8ee; color: #654728; box-shadow: 0 2px 10px #0002; font: 600 14px/1.4 system-ui, sans-serif; text-decoration: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
    a:hover { background: #e7f3e8; }
    a:focus-visible { outline: 3px solid #168a80; outline-offset: 3px; }
    svg { width: 18px; height: 18px; flex: none; }
    @media (prefers-color-scheme: dark) { a { background: #292f2b; color: #f5efdb; border-color: #56665b; } a:hover { background: #344b3f; } }
  `;
  const link = document.createElement("a");
  link.href = "/";
  link.target = "_top";
  link.setAttribute("aria-label", "返回栖站首页");
  link.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m3 11 9-8 9 8M5 10v10h14V10M9 20v-7h6v7"/></svg><span>返回栖站</span>';
  root.append(style, link);
  const mount = () =>
    (document.fullscreenElement || document.body).append(host);
  if (document.body) mount();
  else document.addEventListener("DOMContentLoaded", mount, { once: true });
  document.addEventListener("fullscreenchange", mount);
})();
