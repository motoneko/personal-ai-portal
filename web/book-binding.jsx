import React, { useState } from "react";
export default function Binding({ api, account, changed }) {
  const [confirm, ask] = useState(false),
    [message, say] = useState(""),
    [saving, save] = useState(false);
  const mode = account?.mode;
  async function updateAccount(e) {
    e?.preventDefault();
    if (saving) return;
    const form = e?.currentTarget;
    const password = form?.elements.password;
    say("");
    save(true);
    try {
      const result = await api(
        "books/account",
        form
          ? {
              method: "POST",
              body: {
                email: form.elements.email.value.trim(),
                password: password.value,
                origins: account.origins,
              },
            }
          : { method: "DELETE", body: {} },
      );
      changed(result);
    } catch (err) {
      say(err.message);
    } finally {
      if (password) password.value = "";
      save(false);
    }
  }

  return (
    <div className="settings">
      <div className="binding">
        {mode === "auto" && (
          <p>
            已绑定 · 自动登录 · {account.origin.replace("https://", "")}
            。如需更换账号，请填写新账号。
          </p>
        )}
        {mode === "paused" && <p>自动登录已暂停，请在来源站确认后重新绑定。</p>}
        {mode === "manual" && <p>当前使用服务器配置的授权会话。</p>}
        {mode === "disabled" && <p>服务器尚未启用站内登录。</p>}
        {mode === "locked" && !confirm && (
          <button onClick={() => ask(true)}>解除绑定</button>
        )}
        {message && <p role="alert">{message}</p>}
        {!!account?.origins?.length && !confirm && (
          <form className="bk-signin" onSubmit={updateAccount}>
            <label>
              Z-Library 邮箱
              <input
                type="email"
                name="email"
                autoComplete="off"
                required
                maxLength={320}
                disabled={saving}
              />
            </label>
            <label>
              Z-Library 密码
              <input
                type="password"
                name="password"
                autoComplete="off"
                required
                maxLength={1024}
                disabled={saving}
              />
            </label>
            <p>
              栖站将加密保存账号和密码。绑定后，仅允许向以下入口发送密码，以便在会话失效或入口切换时自动登录。
            </p>
            <div className="bk-hosts">
              {account.origins.map((o) => (
                <code key={o}>{o.replace("https://", "")}</code>
              ))}
            </div>
            <div className="bk-source-row">
              <button className="bk-bind" type="submit" disabled={saving}>
                {saving ? "正在验证…" : "登录并保存"}
              </button>
              {mode !== "unbound" && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => ask(true)}
                >
                  解除绑定
                </button>
              )}
            </div>
          </form>
        )}
        {confirm && (
          <>
            <p>清除栖站保存的账号、密码与会话？已加入的书和阅读进度会保留。</p>
            <div className="bk-source-row">
              <button
                type="button"
                disabled={saving}
                onClick={() => updateAccount()}
              >
                确认解除
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => ask(false)}
              >
                取消
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
