// Network-only: private content never enters Cache Storage.
// Updating must not reload an active page.
self.addEventListener("fetch", (event) => {
  if (
    event.request.mode !== "navigate" ||
    new URL(event.request.url).origin !== self.location.origin
  )
    return;
  event.respondWith(
    fetch(event.request).catch(
      () =>
        new Response(
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>栖站 · 等待联网</title><body style="background:#f7f3df;color:#6b513c;font:18px system-ui;max-width:32em;margin:15vh auto;padding:24px"><h1>小岛正在等待网络</h1><p>恢复连接后重新打开即可。私密内容不会离线缓存。</p><a href="/">重新打开栖站</a></body></html>',
          {
            status: 503,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
            },
          },
        ),
    ),
  );
});
