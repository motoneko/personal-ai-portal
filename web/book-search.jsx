import React, { useState, useEffect, useRef } from "react";
import { SearchIcon, ExternalLinkIcon, CheckIcon } from "naive-icons";
export default function Search({ api, initial, refresh, upload, close }) {
  const [source, setSource] = useState("gutenberg");
  const [query, change] = useState(initial);
  const [rows, list] = useState(null),
    [message, say] = useState(""),
    [pending, busy] = useState(false);
  const [adding, add] = useState(""),
    [added, show] = useState(false);
  const cancel = useRef();
  const z = source === "zlibrary",
    q = query.trim();
  useEffect(() => () => cancel.current?.abort(), []);
  function reset() {
    cancel.current?.abort();
    busy(false);
    say("");
    list(null);
  }
  async function find(term, provider) {
    reset();
    if (!term) return;
    const controller = new AbortController();
    cancel.current = controller;
    busy(true);
    try {
      const results = await api("books/search", {
        method: "POST",
        body: { source: provider, query: term },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) list(results);
    } catch (e) {
      if (!controller.signal.aborted) say(e.message);
    } finally {
      if (!controller.signal.aborted) busy(false);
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
    }
  }
  return (
    <div className="bk-discover">
      <div className="bk-tabs">
        {["gutenberg", "zlibrary"].map((name) => (
          <button
            key={name}
            type="button"
            disabled={!!adding}
            aria-pressed={source === name}
            onClick={() => {
              setSource(name);
              reset();
              if (q) find(q, name);
            }}
          >
            {name === "gutenberg" ? "古登堡计划" : "Z-Library"}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (q && !adding) find(q, source);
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
          disabled={!q || pending || !!adding}
        >
          <SearchIcon size={20} />
          搜索
        </button>
      </form>
      {z ? (
        <div className="bk-zlinks">
          <p>
            站内搜索需要书源授权。也可以带书名去来源站搜索，再导入你有权阅读的电子书。
          </p>
          {q && (
            <a
              target="_blank"
              rel="noopener noreferrer"
              href={"https://z-lib.gd/s/" + encodeURIComponent(q)}
            >
              去 Z-Library 搜索 <ExternalLinkIcon size={15} />
            </a>
          )}
          <button type="button" disabled={!!adding} onClick={upload}>
            从文件导入
          </button>
        </div>
      ) : (
        !rows &&
        !pending && (
          <>
            <p>
              按书名或作者查找公开电子书，支持简繁体匹配。选好版本后可将 EPUB
              加入私人书架。
            </p>
            <div className="bk-chips">
              {["红楼梦", "西游记", "Jane Austen"].map((label) => (
                <button
                  key={label}
                  onClick={() => {
                    change(label);
                    find(label, source);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </>
        )
      )}
      {pending && <p role="status">正在查找书目…</p>}
      {message && <p role="alert">{message}</p>}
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
              <button disabled={b.added || !!adding} onClick={() => acquire(b)}>
                {b.added ? "已收藏" : adding === b.key ? "添加中…" : "加入书架"}
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
