import React, { useState, useEffect, useRef } from "react";
import { SearchIcon, ExternalLinkIcon, CheckIcon } from "naive-icons";
export default function Search({ api, initial, refresh, upload, close }) {
  const [account, setAccount] = useState(null);
  const [edit, manage] = useState(false),
    [confirm, ask] = useState(false),
    [saving, save] = useState(false);

  const [query, change] = useState(initial);
  const [rows, list] = useState(null),
    [message, say] = useState(""),
    [pending, busy] = useState(false);
  const [adding, add] = useState(""),
    [added, show] = useState(false);
  const cancel = useRef();
  const q = query.trim();
  const origin = account?.origin || account?.origins?.[0] || "https://z-lib.gd";
  const mode = account?.mode;
  const ready = mode === "auto" || mode === "manual";
  const checking = useRef();
  async function status() {
    checking.current?.abort();
    checking.current = new AbortController();
    const { signal } = checking.current;
    try {
      const info = await api("books/account", { signal });
      if (!signal?.aborted) setAccount(info);
    } catch (e) {
      if (!signal?.aborted) say(e.message);
    }
  }
  useEffect(() => {
    status();
    return () => {
      checking.current?.abort();
      cancel.current?.abort();
    };
  }, []);
  async function updateAccount(e) {
    e?.preventDefault();
    if (saving) return;
    const form = e?.currentTarget;
    const password = form?.elements.password;
    checking.current?.abort();
    reset();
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
      setAccount(result);
      manage(false);
      ask(false);
    } catch (err) {
      say(err.message);
    } finally {
      if (password) password.value = "";
      save(false);
    }
  }
  function reset() {
    cancel.current?.abort();
    busy(false);
    say("");
    list(null);
  }
  async function find(term) {
    reset();
    if (!term) return;
    const controller = new AbortController();
    cancel.current = controller;
    busy(true);
    try {
      const results = await api("books/search", {
        method: "POST",
        body: { source: "zlibrary", query: term },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) list(results);
    } catch (e) {
      if (!controller.signal.aborted) say(e.message);
    } finally {
      if (!controller.signal.aborted) {
        busy(false);
        status();
      }
    }
  }
  async function acquire(b) {
    add(b.key);
    say("");
    try {
      await api("books/acquire", { method: "POST", body: { key: b.key } });
      list(rows.map((r) => (r.key === b.key ? { ...r, added: true } : r)));
      await refresh();
      show(true);
    } catch (e) {
      say(e.message);
    } finally {
      add("");
      status();
    }
  }
  return (
    <div className="bk-discover">
      <div className="bk-source">
        <div className="bk-source-row">
          <strong>
            {!account
              ? "正在读取账号…"
              : {
                  auto: "已绑定 · 自动登录",
                  manual: "已由服务器授权",
                  unbound: "尚未绑定账号",
                  paused: "自动登录已暂停",
                  disabled: "站内登录未启用",
                  locked: "授权配置已变更",
                }[mode]}
          </strong>
          {!!account?.origins?.length && (
            <button
              type="button"
              disabled={saving || pending || !!adding}
              aria-expanded={edit}
              onClick={() => {
                reset();
                ask(false);
                manage(!edit);
              }}
            >
              {edit ? "收起" : mode === "unbound" ? "绑定账号" : "管理账号"}
            </button>
          )}
          {mode === "locked" && !confirm && (
            <button onClick={() => ask(true)}>解除绑定</button>
          )}
        </div>
        {ready && !edit && <small>{origin.replace("https://", "")}</small>}
        {mode === "paused" && !edit && (
          <p>请检查密码或在来源站完成验证，再重新绑定。</p>
        )}
        {mode === "locked" && <p>如需重新绑定，请先清除已保存的账号。</p>}
        {edit && !confirm && (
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
      {message && <p role="alert">{message}</p>}
      {!edit && !confirm && (
        <>
          <form
            className="bk-query"
            onSubmit={(e) => {
              e.preventDefault();
              if (q && ready && !pending && !adding) find(q);
            }}
          >
            <input
              type="search"
              aria-label="搜索在线书目"
              placeholder="输入书名或作者"
              value={query}
              maxLength={100}
              disabled={!!adding}
              onChange={(e) => {
                change(e.target.value);
                reset();
              }}
            />
            <button
              type="submit"
              aria-label="搜索书目"
              disabled={!ready || !q || pending || !!adding}
            >
              <SearchIcon size={20} />
              搜索
            </button>
          </form>
          <div className="bk-zlinks">
            {q && (
              <a
                target="_blank"
                rel="noopener noreferrer"
                href={origin + "/s/" + encodeURIComponent(q)}
              >
                去 Z-Library 搜索 <ExternalLinkIcon size={15} />
              </a>
            )}
            <button type="button" disabled={!!adding} onClick={upload}>
              从文件导入
            </button>
          </div>
          {pending && <p role="status">正在查找书目…</p>}
          {added && (
            <button className="bk-back" onClick={close}>
              <CheckIcon size={18} />
              已添加，回书架阅读
            </button>
          )}
          {rows && (
            <div className="bk-online">
              {rows.length === 0 && (
                <p>没有匹配的书目，试试原文书名或更短的关键词。</p>
              )}
              {rows.map((b) => (
                <article key={b.key}>
                  <div>
                    <a href={b.link} target="_blank" rel="noopener noreferrer">
                      {b.title} <ExternalLinkIcon size={14} />
                    </a>
                    <small>
                      {[b.author, b.language, b.format.toUpperCase()]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </div>
                  <button
                    disabled={b.added || !!adding}
                    onClick={() => acquire(b)}
                  >
                    {b.added
                      ? "已收藏"
                      : adding === b.key
                        ? "添加中…"
                        : "加入书架"}
                  </button>
                </article>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
