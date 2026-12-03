// Resume behind a neutral veil: never reveal a stale authenticated snapshot.
(() => {
  const style = document.createElement("style");
  style.textContent = `
    html[data-session-pending] body > :not(#session-veil) { visibility:hidden !important; }
    #session-veil { visibility:visible !important; position:fixed; inset:0; z-index:2147483647; background:#f7f3df; color:#354738; padding:24px; display:grid; place-content:center; gap:16px; font:18px system-ui; text-align:center; }
    #session-veil[hidden] { display:none; }
    @media(prefers-color-scheme:dark) { #session-veil { background:#232821; color:#eee8d9; } }
    html[data-portal-theme="dark"] #session-veil { background:#232821; color:#eee8d9; }
    html[data-portal-theme="light"] #session-veil { background:#f7f3df; color:#354738; }
  `;
  document.head.append(style);
  let locked = false,
    pending = null,
    veil;
  function conceal(message = "正在确认登录状态…") {
    document.documentElement.setAttribute("data-session-pending", "");
    if (!document.body) return;
    if (!veil) {
      veil = document.createElement("div");
      veil.id = "session-veil";
      veil.setAttribute("role", "status");
      const label = document.createElement("span");
      const retry = document.createElement("button");
      retry.textContent = "重试";
      retry.onclick = () => resume();
      veil.append(label, retry);
      document.body.append(veil);
    }
    veil.firstChild.textContent = message;
    veil.hidden = false;
  }
  function reveal() {
    if (locked) return;
    document.documentElement.removeAttribute("data-session-pending");
    if (veil) veil.hidden = true;
  }
  function lock() {
    locked = true;
    conceal("请重新登录");
    document.title = "栖站";
    location.replace("/");
  }
  function check() {
    if (pending) return pending;
    pending = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch("/portal-api/session", {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401 || response.status === 403) {
          lock();
          return;
        }
        if (!response.ok) throw new Error("Unavailable");
        const session = await response.json();
        if (session.authenticated === false) {
          lock();
          return;
        }
        if (session.authenticated !== true) throw new Error("Invalid session");
        reveal();
      } catch {
        conceal("网络暂时不可用，请检查连接后重试。");
      } finally {
        clearTimeout(timer);
        pending = null;
      }
    })();
    return pending;
  }
  function resume() {
    conceal();
    return check();
  }
  addEventListener("storage", (e) => {
    if (e.key === "portal-auth-changed") lock();
  });
  addEventListener("pageshow", (e) => {
    if (e.persisted) resume();
  });
  addEventListener("pagehide", () => conceal());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) conceal();
    else resume();
  });
  addEventListener("online", resume);
  setInterval(() => {
    if (!document.hidden) check();
  }, 15000);
})();
