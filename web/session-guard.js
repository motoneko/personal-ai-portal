// Publicly meaningful names stay in the authenticated application bundle.
(() => {
  let locked = false;
  function lock() {
    locked = true;
    document.documentElement.style.visibility = "hidden";
    document.title = "栖站";
    location.replace("/");
  }
  async function check() {
    try {
      const response = await fetch("/portal-api/session", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok || !(await response.json()).authenticated) {
        lock();
        return false;
      }
      return !locked;
    } catch {
      return false;
    }
  }
  addEventListener("storage", (event) => {
    if (event.key === "portal-auth-changed") lock();
  });
  addEventListener("pageshow", async (event) => {
    if (event.persisted) {
      document.documentElement.style.visibility = "hidden";
      if (await check()) document.documentElement.style.visibility = "";
    }
  });
  addEventListener("pagehide", () => {
    document.documentElement.style.visibility = "hidden";
  });
  document.addEventListener("visibilitychange", async () => {
    if (!document.hidden) {
      document.documentElement.style.visibility = "hidden";
      if (await check()) document.documentElement.style.visibility = "";
    }
  });
  addEventListener("online", async () => {
    if (await check()) document.documentElement.style.visibility = "";
  });
  setInterval(() => {
    if (!document.hidden) check();
  }, 15000);
})();
