import arrivalCSS from "./arrival.css";
// Resume behind a neutral veil: never reveal a stale authenticated snapshot.
(() => {
  const style = document.createElement("style");
  style.textContent = arrivalCSS;
  document.head.append(style);
  let locked = false,
    pending = null,
    veil,
    label,
    retry;
  function conceal(message = "正在确认登录状态…", canRetry = false) {
    document.documentElement.setAttribute("data-session-pending", "");
    if (!document.body) return;
    if (!veil) {
      veil = document.createElement("div");
      veil.id = "session-veil";
      veil.className = "arrival-screen";
      veil.setAttribute("role", "status");
      const card = document.createElement("div");
      card.className = "arrival-card";
      const badge = document.createElement("span");
      badge.className = "arrival-badge";
      badge.innerHTML =
        '<svg viewBox="0 0 32 32" fill="none" aria-hidden="true"><path d="M25 6C12 4 5 10 7 19c2 9 17 11 18-13Z" fill="currentColor" opacity=".18"/><path d="M25 6C12 4 5 10 7 19c2 9 17 11 18-13ZM6 27l13-14" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      const title = document.createElement("h2");
      title.textContent = "栖站";
      label = document.createElement("p");
      retry = document.createElement("button");
      retry.type = "button";
      retry.className = "arrival-retry";
      retry.textContent = "重试";
      retry.onclick = () => resume();
      card.append(badge, title, label, retry);
      veil.append(card);
      document.body.append(veil);
    }
    label.textContent = message;
    retry.hidden = !canRetry;
    retry.disabled = !canRetry;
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
        conceal("网络暂时不可用，请检查连接后重试。", true);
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
