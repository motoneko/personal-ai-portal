// Runs before page content paints; contains no private routes or account data.
(() => {
  if (window.portalTheme) return;
  const key = "portal.appearance.v1";
  const media = matchMedia("(prefers-color-scheme: dark)");
  const valid = (value) =>
    ["system", "light", "dark"].includes(value) ? value : "system";
  let preference = "system",
    saved = true;
  try {
    preference = valid(localStorage.getItem(key));
  } catch {
    saved = false;
  }
  const get = () => ({
    preference,
    resolved:
      preference === "system" ? (media.matches ? "dark" : "light") : preference,
    saved,
  });
  function apply() {
    const state = get();
    document.documentElement.dataset.portalTheme = state.resolved;
    document.documentElement.style.colorScheme = state.resolved;
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "theme-color";
      document.head.append(meta);
    }
    meta.content = state.resolved === "dark" ? "#232821" : "#f7f3df";
    window.dispatchEvent(
      new CustomEvent("portal-theme-change", { detail: state }),
    );
  }
  window.portalTheme = {
    get,
    set(value) {
      preference = valid(value);
      try {
        localStorage.setItem(key, preference);
        saved = true;
      } catch {
        saved = false;
      }
      apply();
    },
  };
  const changed = () => apply();
  if (media.addEventListener) media.addEventListener("change", changed);
  else media.addListener(changed);
  window.addEventListener("storage", (event) => {
    if (event.key === key || event.key === null) {
      try {
        preference = valid(localStorage.getItem(key));
      } catch {}
      apply();
    }
  });
  window.addEventListener("pageshow", changed);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) apply();
  });
  apply();
})();
