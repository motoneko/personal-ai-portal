// Runs only in the opaque sandbox for a single, confirmed HTTPS host.
(() => {
  const host = document.body.dataset.host;
  window.addEventListener(
    "message",
    async (event) => {
      if (
        parent === window ||
        event.source !== parent ||
        event.origin !== document.body.dataset.origin ||
        event.data !== host
      )
        return;
      const report = (sample) =>
        parent.postMessage({ host, sample }, event.origin);
      for (let i = 0; i < 6 && !document.hidden; i++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        const began = performance.now();
        try {
          await fetch("https://" + host + "/", {
            method: "HEAD",
            mode: "no-cors",
            redirect: "follow",
            cache: "no-store",
            credentials: "omit",
            referrerPolicy: "no-referrer",
            signal: controller.signal,
          });
          // The response is opaque. Any HTTP status counts as a round trip.
          report(Math.round(performance.now() - began));
        } catch {
          report(null);
        } finally {
          clearTimeout(timer);
        }
        if (i < 5) await new Promise((resolve) => setTimeout(resolve, 750));
      }
    },
    { once: true },
  );
})();
