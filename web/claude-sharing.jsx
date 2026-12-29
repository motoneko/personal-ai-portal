import React, { useState, useEffect, useRef } from "react";
import { Button } from "animal-island-ui";
import "./claude-sharing.css";

const format = (s) =>
  new Date(s * 1000).toLocaleString("zh-CN", { hour12: false });
export default function ClaudeSharing({ api, target, close }) {
  const dialog = useRef(),
    link = useRef();
  const [password, setPassword] = useState(""),
    [hours, duration] = useState(24),
    [control, setControl] = useState(false),
    [confirm, setConfirm] = useState(false),
    [shown, show] = useState(false),
    [result, setResult] = useState(null),
    [list, update] = useState(null),
    [error, report] = useState(""),
    [notice, notify] = useState(""),
    [busy, setBusy] = useState(false);
  const filtered = list?.filter((s) => !target.id || s.session === target.id);
  async function refresh() {
    const value = await api("claude/shares");
    update(value.shares);
  }
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    refresh().catch((e) => report(e.message));
    return () => el.close();
  }, []);
  async function perform(fn) {
    if (busy) return;
    setBusy(true);
    report("");
    notify("");
    try {
      await fn();
    } catch (e) {
      report(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function create(e) {
    e.preventDefault();
    await perform(async () => {
      const value = await api("claude/shares", {
        method: "POST",
        body: {
          session: target.id,
          project: target.project,
          offset: target.offset || 0,
          password,
          hours,
          control,
          confirmed: confirm,
        },
      });
      setPassword("");
      show(false);
      setConfirm(false);
      setResult(value);
      await refresh();
    });
  }
  async function revoke(s) {
    if (!window.confirm("撤销这条链接并断开对应访客？已开始的任务仍会继续。"))
      return;
    await perform(async () => {
      await api("claude/shares/" + s.id + "/revoke", {
        method: "POST",
        body: {},
      });
      if (s.id === result?.id) setResult(null);
      notify("已撤销链接并断开对应访客。");
      await refresh();
    });
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(result.url);
      notify("链接已复制，请单独发送密码。");
    } catch {
      link.current?.select();
      notify("链接已选中，请手动复制。");
    }
  }
  return (
    <dialog
      ref={dialog}
      className="cshare"
      aria-labelledby="cshare-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <div>
          <small>CLAUDE · 访客访问</small>
          <h2 id="cshare-title">{target.id ? "分享会话" : "分享管理"}</h2>
        </div>
        <Button size="small" disabled={busy} onClick={close}>
          关闭
        </Button>
      </header>
      {target.id && <div className="cs-name">{target.name}</div>}
      {target.id && !result && (
        <form onSubmit={create}>
          <label>
            独立分享密码
            <div className="cs-row">
              <input
                aria-label="独立分享密码"
                type={shown ? "text" : "password"}
                value={password}
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                placeholder="至少 8 位，与栖站登录密码不同"
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <Button
                size="small"
                htmlType="button"
                onClick={() => show(!shown)}
              >
                {shown ? "隐藏" : "显示"}
              </Button>
            </div>
          </label>
          <label>
            有效期
            <select
              value={hours}
              onChange={(e) => duration(Number(e.target.value))}
            >
              {[
                [1, "1 小时"],
                [24, "1 天"],
                [168, "7 天"],
                [720, "30 天"],
              ].map(([n, t]) => (
                <option key={n} value={n}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <fieldset>
            <legend>访客权限</legend>
            <div className="cs-roles">
              {[
                [false, "仅查看"],
                [true, "完整操作"],
              ].map(([c, t]) => (
                <button
                  type="button"
                  key={t}
                  aria-pressed={c === control}
                  onClick={() => {
                    setControl(c);
                    setConfirm(false);
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
          </fieldset>
          {control ? (
            <div className="cs-alert">
              <strong>仅分享给完全信任的人</strong>
              <p>
                访客能输入指令、回答提问、使用你的 Claude
                额度并恢复此会话。终端启用了免审批，命令能读写执行器内的其他项目和凭据。撤销链接不会撤回已执行的操作。
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={confirm}
                  onChange={(e) => setConfirm(e.target.checked)}
                  required
                />{" "}
                我了解风险，允许访客操作终端
              </label>
            </div>
          ) : (
            <p>
              访客可查看和复制此会话的实时输出与历史内容，无法输入指令。请先检查内容中是否含有敏感信息。
            </p>
          )}
          <Button
            htmlType="submit"
            disabled={
              busy ||
              Array.from(password.trim()).length < 8 ||
              (control && !confirm)
            }
          >
            生成分享链接
          </Button>
        </form>
      )}
      {result && (
        <section className="cs-result">
          <strong>链接已生成 · {control ? "完整操作" : "仅查看"}</strong>
          <p>链接只显示一次，密码请通过其他渠道发送。</p>
          <div className="cs-row">
            <input
              ref={link}
              aria-label="分享链接"
              value={result.url}
              readOnly
              onFocus={(e) => e.target.select()}
            />
            <Button size="small" onClick={copy}>
              复制链接
            </Button>
          </div>
          <small>有效至 {format(result.expires)}</small>
        </section>
      )}
      {error && (
        <p className="cs-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <section className="cs-list">
        <h3>{target.id ? "此会话的有效链接" : "全部有效链接"}</h3>
        {filtered?.length === 0 && (
          <p>暂无有效链接。可以在会话旁点「分享」。</p>
        )}
        {filtered?.map((s) => (
          <article key={s.id}>
            <div>
              <b>{s.title}</b>
              <small>
                {s.control ? "完整操作" : "仅查看"} · {s.id.slice(0, 8)} ·{" "}
                {format(s.expires)} 到期
              </small>
            </div>
            <Button size="small" disabled={busy} onClick={() => revoke(s)}>
              撤销
            </Button>
          </article>
        ))}
      </section>
    </dialog>
  );
}
