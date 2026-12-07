import React, { useEffect, useRef, useState } from "react";
import { Button, Card, Select, Tag } from "animal-island-ui";
import { BookmarkIcon, CompassIcon, RefreshIcon } from "naive-icons";
import "./fmhy.css";

export default function FMHY({ api }) {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  const [search, setSearch] = useState(""),
    [query, setQuery] = useState("");
  const [category, setCategory] = useState(""),
    [section, setSection] = useState("");
  const [starred, setStarred] = useState(false),
    [favorites, setFavorites] = useState(false);
  const [page, setPage] = useState(1),
    [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true),
    [saving, setSaving] = useState("");
  const generation = useRef(0);
  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => {
    let active = true,
      timer;
    const current = ++generation.current;
    setLoading(true);
    const params = new URLSearchParams({
      q: query,
      category,
      section,
      starred: starred ? "1" : "0",
      favorites: favorites ? "1" : "0",
      page: String(page),
    });
    async function load() {
      try {
        const value = await api(`fmhy?${params}`);
        if (!active) return;
        setData(value);
        setError("");
        setLoading(false);
        if (page > 1 && !value.items.length) {
          setPage(1);
          return;
        }
        if (value.refreshing) timer = setTimeout(load, 2500);
      } catch (e) {
        if (active) {
          setError(e.message);
          setLoading(false);
        }
      }
    }
    load();
    return () => {
      active = false;
      clearTimeout(timer);
      if (generation.current === current) generation.current++;
    };
  }, [api, query, category, section, starred, favorites, page, version]);
  useEffect(() => {
    if (!data?.retryAfter || data.refreshing) return;
    const timer = setTimeout(
      () => setVersion((v) => v + 1),
      (data.retryAfter + 1) * 1000,
    );
    return () => clearTimeout(timer);
  }, [data?.retryAfter, data?.refreshing]);
  function chooseCategory(value) {
    setCategory(value);
    setSection("");
    setPage(1);
  }
  async function refresh() {
    setError("");
    try {
      await api("fmhy/refresh", { method: "POST", body: {} });
      setVersion((v) => v + 1);
    } catch (e) {
      setError(e.message);
    }
  }
  async function favorite(entry) {
    setSaving(entry.id);
    const current = generation.current;
    try {
      await api("fmhy/favorite", {
        method: "POST",
        body: { id: entry.id, favorite: !entry.favorite },
      });
      if (generation.current === current) setVersion((v) => v + 1);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving("");
    }
  }
  const categoryOptions = [
    { key: "", label: "全部分类" },
    ...(data?.categories || []).map((c) => ({
      key: c.id,
      label: `${c.name} · ${c.count}`,
    })),
  ];
  const pages = Math.max(1, Math.ceil((data?.total || 0) / 36));
  return (
    <div className="fmhy-library">
      <Card className="fmhy-intro">
        <div className="fmhy-intro-row">
          <div>
            <span className="fmhy-eyebrow">
              <CompassIcon size={18} /> 岛屿发现馆
            </span>
            <h2>把互联网的好东西，收进小岛。</h2>
            <p>
              浏览 FMHY
              社区整理的工具、学习资料与免费资源，收藏下一次会用到的灵感。
            </p>
          </div>
          <Button
            onClick={refresh}
            disabled={
              loading || data?.refreshing || (data?.retryAfter || 0) > 0
            }
          >
            <RefreshIcon size={17} />
            {data?.refreshing ? "正在同步" : "更新目录"}
          </Button>
        </div>
        <div className="fmhy-provenance">
          来源：
          <a
            href="https://github.com/fmhy/FMHY"
            target="_blank"
            rel="noopener noreferrer"
          >
            FMHY
          </a>{" "}
          ·{" "}
          <a
            href="https://github.com/fmhy/edit"
            target="_blank"
            rel="noopener noreferrer"
          >
            社区目录
          </a>{" "}
          · 栖站独立浏览模块
          {data?.updated && (
            <span>更新于 {new Date(data.updated).toLocaleString("zh-CN")}</span>
          )}
          {data?.commit && (
            <a
              href={`https://github.com/fmhy/edit/tree/${data.commit}/docs`}
              target="_blank"
              rel="noopener noreferrer"
            >
              查看来源版本
            </a>
          )}
        </div>
      </Card>
      <div className="fmhy-layout">
        <aside className="fmhy-sidebar" aria-label="资源分类">
          <Card>
            <h3>逛逛分类</h3>
            <nav>
              {categoryOptions.map((c) => (
                <button
                  key={c.key}
                  className={category === c.key ? "active" : ""}
                  aria-pressed={category === c.key}
                  onClick={() => chooseCategory(c.key)}
                >
                  {c.label}
                </button>
              ))}
            </nav>
          </Card>
        </aside>
        <section className="fmhy-content" aria-label="资源目录">
          <Card className="fmhy-filters">
            <label htmlFor="fmhy-search">寻找资源</label>
            <input
              id="fmhy-search"
              type="search"
              maxLength={200}
              placeholder="搜索名称、用途或域名，例如 Python、PDF…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <div className="fmhy-mobile-category">
              <Select
                aria-label="资源分类"
                placeholder="全部分类"
                value={category}
                onChange={chooseCategory}
                options={categoryOptions}
              />
            </div>
            <div className="fmhy-filter-row">
              <Button
                type={starred ? "primary" : "default"}
                aria-pressed={starred}
                onClick={() => {
                  setStarred(!starred);
                  setPage(1);
                }}
              >
                ☆ 社区星标
              </Button>
              <Button
                type={favorites ? "primary" : "default"}
                aria-pressed={favorites}
                onClick={() => {
                  setFavorites(!favorites);
                  setPage(1);
                }}
              >
                <BookmarkIcon size={16} />
                我的收藏{data ? ` · ${data.favoriteCount}` : ""}
              </Button>
              {category && (
                <Select
                  aria-label="细分主题"
                  placeholder="全部主题"
                  value={section}
                  onChange={(v) => {
                    setSection(v);
                    setPage(1);
                  }}
                  options={[
                    { key: "", label: "全部主题" },
                    ...(data?.sections || []).map((s) => ({
                      key: s,
                      label: s,
                    })),
                  ]}
                />
              )}
            </div>
          </Card>
          {(error || data?.error) && (
            <p role="alert" className="fmhy-message">
              {error || data.error}
              <Button type="text" onClick={() => setVersion((v) => v + 1)}>
                重新加载
              </Button>
            </p>
          )}
          <div className="fmhy-result-count" role="status" aria-live="polite">
            {loading
              ? "正在寻找资源…"
              : data?.refreshing && !data?.updated
                ? "首次整理目录中，稍等片刻即可浏览。"
                : `${data?.total || 0} 项资源 · 第 ${page} / ${pages} 页`}
          </div>
          {!loading && data?.updated && data.items.length === 0 && (
            <Card>
              <p>还没有找到资源。试试其他关键词，或关闭筛选。</p>
            </Card>
          )}
          <div className="fmhy-results" aria-busy={loading}>
            {!loading &&
              data?.items.map((entry) => (
                <Card key={entry.id} className="fmhy-resource">
                  <div className="fmhy-resource-heading">
                    <h3>
                      <a
                        href={entry.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {entry.title} <span aria-hidden="true">↗</span>
                      </a>
                    </h3>
                    <Button
                      type={entry.favorite ? "primary" : "text"}
                      aria-label={`${entry.favorite ? "取消收藏" : "收藏"} ${entry.title}`}
                      aria-pressed={entry.favorite}
                      disabled={!!saving}
                      onClick={() => favorite(entry)}
                    >
                      <BookmarkIcon size={18} />
                    </Button>
                  </div>
                  <div className="fmhy-resource-meta">
                    {entry.starred && <Tag>社区星标</Tag>}
                    <span>{entry.section}</span>
                  </div>
                  <p>{entry.description}</p>
                  <a
                    className="fmhy-domain"
                    href={entry.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {new URL(entry.url).hostname}
                  </a>
                  {!!entry.links.length && (
                    <details>
                      <summary>相关链接 · {entry.links.length}</summary>
                      <div className="fmhy-links">
                        {entry.links.map((link, i) => (
                          <a
                            key={i}
                            href={link.url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            {link.name} ↗
                          </a>
                        ))}
                      </div>
                    </details>
                  )}
                </Card>
              ))}
          </div>
          {pages > 1 && (
            <div className="fmhy-pagination">
              <Button
                disabled={loading || page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                上一页
              </Button>
              <span>
                {page} / {pages}
              </span>
              <Button
                disabled={loading || page >= pages}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </Button>
            </div>
          )}
          <p className="fmhy-footnote">
            条目描述保留来源语言；星标来自 FMHY 社区。外部资源将在新标签页打开。
          </p>
        </section>
      </div>
    </div>
  );
}
