(async () => {
  const status = document.getElementById("share-status");
  const token = location.hash.slice(1);
  if (!/^[a-f0-9]{64}$/.test(token)) {
    status.textContent = "请使用包含完整访问凭据的分享链接。链接过期或被撤销后，需要分享者重新发送。";
    return;
  }
  try {
    const response = await fetch("api/session", {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "暂时无法打开分享，请稍后重试。");
    }
    history.replaceState(null, "", location.pathname);
    location.reload();
  } catch (e) { status.textContent = e.message; }
})();
