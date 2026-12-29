(() => {
  const secret = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const form = document.querySelector("form"),
    button = form.querySelector("button"),
    password = document.getElementById("pass"),
    msg = document.getElementById("message");
  if (!/^[a-f0-9]{64}$/.test(secret)) {
    form.hidden = true;
    msg.textContent = "请重新打开分享者发来的完整链接。";
    return;
  }
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = "正在验证…";
    msg.textContent = "";
    try {
      const res = await fetch("api/join", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret, password: password.value }),
      });
      if (!res.ok) {
        msg.textContent =
          res.status === 429
            ? "尝试过于频繁，请稍后再试。"
            : "密码不正确，或分享链接已失效。";
        password.focus();
        return;
      }
      if (!(await res.json()).ok) throw Error();
      password.value = "";
      location.replace(location.pathname);
    } catch {
      msg.textContent = "暂时无法连接，请稍后再试。";
    } finally {
      button.disabled = false;
      button.textContent = "进入会话";
    }
  };
})();
