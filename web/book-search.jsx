import React, {
  useState,
  useEffect,
  useRef,
  useLayoutEffect,
  useCallback,
} from "react";
import {
  BookOpenIcon,
  ArrowLeftIcon,
  ClockIcon,
  ListIcon,
  ChevronDownIcon,
  SearchIcon,
  CloseIcon,
  ExternalLinkIcon,
  TrashIcon,
} from "naive-icons";
import Binding from "./book-binding.jsx";
import { Edition } from "./book-edition.jsx";
import {
  expired,
  distinct,
  isActive,
  language,
  sameBook,
  defaults,
  preferences,
  filterBooks,
  useBookQueue,
} from "./book-finder-data.js";
import "./book-finder.css";

function Pick({ label, value, options, onChange }) {
  return (
    <label className={"pick" + (value ? " changed" : "")}>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {Object.entries(options).map(([val, name]) => (
          <option key={val} value={val}>
            {name}
          </option>
        ))}
      </select>
      <ChevronDownIcon size={15} />
    </label>
  );
}
const titles = {
  find: "Z-Library 找书",
  account: "账号管理",
  tasks: "添加任务",
  detail: "版本详情",
  similar: "确认版本",
  recent: "搜索历史",
};
const back = () => history.back();

export default function Search({
  api,
  Panel,
  books,
  refresh,
  read,
  view,
  navigate,
  seed,
  jobCount,
}) {
  const screen = view?.screen;
  const [account, setAccount] = useState(null),
    [message, say] = useState(""),
    [historyList, setHistory] = useState([]);
  const [draft, type] = useState(""),
    [term, setTerm] = useState(""),
    [rows, list] = useState([]),
    [paging, setPaging] = useState({ page: 0, more: false });
  const [selected, select] = useState(""),
    [filters, filter] = useState(defaults),
    [batch, batching] = useState(false),
    [checked, check] = useState(new Set());
  const [pending, busy] = useState(false),
    [similar, compare] = useState([]),
    [options, expand] = useState(false);
  const listEl = useRef(),
    scroll = useRef(0),
    controller = useRef(),
    accountCheck = useRef(),
    recentRequest = useRef(),
    details = useRef();
  const queue = useBookQueue(api, refresh, jobCount, screen);
  const jobs = new Map(queue.jobs.map((j) => [j.book.key, j])),
    running = queue.jobs.filter(isActive).length;
  const mode = account?.mode,
    ready = mode === "manual" || mode === "auto";
  const origin = account?.origin || account?.origins?.[0] || "https://z-lib.gd";
  const local = new Map(books.map((b) => [b.id, b]));
  const owned = (b) => local.get(b.key);
  const visible = filterBooks(rows, filters, owned),
    chosen = visible.find((b) => b.key === selected) || visible[0];
  const shown =
    screen === "detail" ? rows.find((b) => b.key === view.key) : chosen;
  const needsRefresh = queue.error.includes("书目已过期");
  const changes = Object.keys(defaults).some((k) => filters[k] !== defaults[k]);
  const q = draft.trim();
  const status = useCallback(async () => {
    accountCheck.current?.abort();
    const c = new AbortController();
    accountCheck.current = c;
    try {
      const info = await api("books/account", { signal: c.signal });
      if (!c.signal.aborted) setAccount(info);
    } catch (e) {
      if (!c.signal.aborted) say(e.message);
    }
  }, [api]);
  const recent = useCallback(
    async (body) => {
      recentRequest.current?.abort();
      const c = new AbortController();
      recentRequest.current = c;
      try {
        const r = await api("books/history", {
          signal: c.signal,
          ...(body ? { method: "DELETE", body } : {}),
        });
        if (!c.signal.aborted) setHistory(r);
      } catch (e) {
        if (!c.signal.aborted) say(e.message);
      }
    },
    [api],
  );
  useEffect(
    () => () => {
      controller.current?.abort();
      accountCheck.current?.abort();
      recentRequest.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (screen === "find") {
      if (seed.current !== null) {
        type(seed.current);
        seed.current = null;
      }
      status();
      if (!term) recent();
      // Refresh only an already submitted search on return, never a draft.
      else if (ready && !pending && expired(chosen))
        search(term, chosen.page, chosen);
    } else if (screen === "recent") recent();
  }, [screen, status, recent, seed]);
  useLayoutEffect(() => {
    if (screen === "find" && listEl.current)
      listEl.current.scrollTop = scroll.current;
  }, [screen]);
  useLayoutEffect(() => {
    if (details.current) details.current.scrollTop = 0;
  }, [chosen?.key]);
  function top() {
    scroll.current = 0;
    if (listEl.current) listEl.current.scrollTop = 0;
  }
  function clearSelection() {
    batching(false);
    check(new Set());
  }
  function patchFilter(change) {
    filter((f) => ({ ...f, ...change }));
    top();
  }
  async function search(query, page = 1, renew = null) {
    if (!query || !ready) return;
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    busy(true);
    say("");
    try {
      const res = await api("books/search", {
        method: "POST",
        body: {
          source: "zlibrary",
          query,
          page,
          ...(renew ? { refresh: true } : {}),
        },
        signal: c.signal,
      });
      if (c.signal.aborted) return;
      const data = Array.isArray(res) ? res : res.books;
      if (renew) {
        const fresh = data.find((b) => b.key === renew.key);
        list((old) =>
          old.flatMap((b) =>
            b.page === page
              ? data.find((row) => row.key === b.key) ||
                (b.key === renew.key ? [] : [b])
              : [b],
          ),
        );
        if (!fresh) {
          say("原版本已不在这页，请重新搜索后选择。");
          return;
        }
        if (screen === "similar") back();
        say("书目已刷新，请确认版本后再次添加。");
        return;
      }
      if (page === 1) {
        list(distinct(data));
        setTerm(query);
        select("");
        filter((last) => ({
          ...last,
          language: data.some((b) => language(b.language) === last.language)
            ? last.language
            : "",
          year: data.some((b) => String(b.year) === last.year) ? last.year : "",
        }));
        clearSelection();
        top();
      } else list((old) => distinct([...old, ...data]));
      setPaging({
        page,
        more:
          !!res.more &&
          (page === 1 ||
            !data.length ||
            data.some((b) => !rows.some((old) => old.key === b.key))),
      });
    } catch (e) {
      if (!c.signal.aborted) say(e.message);
    } finally {
      if (!c.signal.aborted) {
        busy(false);
        status();
      }
    }
  }
  function changed(info) {
    accountCheck.current?.abort();
    controller.current?.abort();
    recentRequest.current?.abort();
    setAccount(info);
    list([]);
    setTerm("");
    setHistory([]);
    setPaging({ page: 0, more: false });
    clearSelection();
    filter(defaults);
    say("");
    busy(false);
    top();
    if (history.state?.finder?.screen === "account") back();
  }
  const toggle = (key) =>
    check((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  async function enqueue(group, confirmed = false) {
    if (!ready) {
      navigate("account");
      return;
    }
    const old = group.find(expired);
    if (old) {
      await search(term, old.page, old);
      return;
    }
    if (
      !confirmed &&
      group.some(
        (b) =>
          books.some((a) => sameBook(a, b)) ||
          queue.jobs.some(
            (job) =>
              isActive(job) && job.book.key !== b.key && sameBook(job.book, b),
          ) ||
          group.some((a) => a.key !== b.key && sameBook(a, b)),
      )
    ) {
      compare(group);
      navigate("similar");
      return;
    }
    const ok = await queue.sync({
      items: group.map((b) => ({ key: b.key, version: b.version })),
    });
    if (ok) {
      clearSelection();
      say("");
      if (confirmed && history.state?.finder?.screen === "similar") back();
    }
  }
  function pick(b) {
    select(b.key);
    if (matchMedia("(max-width:840px)").matches) navigate("detail", b.key);
  }
  function openJob(b) {
    if (screen === "tasks") back();
    type(b.title);
    filter(defaults);
    search(b.title);
  }
  const ui = {
    jobs,
    owned,
    read,
    batch,
    checked,
    toggle,
    pick,
    sending: queue.sending,
    selected: chosen?.key,
    add: (b, stale) => (stale ? search(term, b.page, b) : enqueue([b])),
  };
  if (!screen || screen === "import") return null;
  const toolbar = (
    <header className="row between top">
      {screen !== "find" && (
        <button className="back" onClick={back}>
          <ArrowLeftIcon size={18} />
          返回
        </button>
      )}
      <h2 className="title">
        {screen === "find" && <BookOpenIcon size={30} />}
        {titles[screen]}
      </h2>
      <div className="row">
        {screen === "find" && (
          <button
            className={"account" + (!ready ? " paused" : "")}
            aria-label={mode === "unbound" ? "绑定账号" : "管理账号"}
            onClick={() => navigate("account")}
          >
            <span className="dot" />
            {!account
              ? "读取中"
              : ready
                ? "已绑定"
                : mode === "unbound"
                  ? "绑定账号"
                  : mode === "paused"
                    ? "需验证"
                    : mode === "disabled"
                      ? "未启用"
                      : "需更新"}
            <ChevronDownIcon size={14} />
          </button>
        )}
        <button
          className="collapse"
          title="收起并保留找书结果"
          onClick={() => history.go(-view.level)}
        >
          <ChevronDownIcon size={17} />
          收起
        </button>
      </div>
    </header>
  );
  const chooseHistory = (t) => {
    if (screen === "recent") back();
    type(t);
    if (ready) search(t);
  };
  const historyBox = (
    <div className="past">
      <div className="row between">
        <b>最近搜索</b>
        {!!historyList.length && (
          <button onClick={() => recent({ all: true })}>清空</button>
        )}
      </div>
      {historyList.length ? (
        historyList.map((t) => (
          <div className="row between past-item" key={t}>
            <button onClick={() => chooseHistory(t)}>
              <ClockIcon size={17} />
              {t}
            </button>
            <button
              aria-label={"删除记录 " + t}
              onClick={() => recent({ term: t })}
            >
              <CloseIcon size={17} />
            </button>
          </div>
        ))
      ) : (
        <p>还没有搜索记录</p>
      )}
    </div>
  );
  const alerts = queue.error || message;
  const choices = (items, all) =>
    Object.fromEntries([
      ["", all],
      ...Array.from(new Set(items.filter(Boolean))).map((i) => [i, i]),
    ]);
  const selectedRows = rows.filter(
    (b) => checked.has(b.key) && !owned(b) && !isActive(jobs.get(b.key)),
  );
  const jobsLabel = running
    ? "添加中 " + running
    : "任务" +
      (queue.jobs.filter((j) => j.state === "failed").length
        ? " · 有失败"
        : "");
  return (
    <Panel title={titles[screen]} toolbar={toolbar} onClose={back}>
      {alerts && (
        <div className="notice" role="alert">
          <span>{alerts}</span>
          <button
            onClick={() => {
              if (needsRefresh && term) {
                queue.sync();
                search(term);
              } else if (queue.error) queue.sync();
              else say("");
            }}
          >
            {needsRefresh && term
              ? "刷新结果"
              : queue.error
                ? "同步任务"
                : "知道了"}
          </button>
        </div>
      )}
      {screen === "find" ? (
        <div className="browse">
          <div className="toolbar">
            <form
              className="row query"
              onSubmit={(e) => {
                e.preventDefault();
                if (!pending) search(q);
              }}
            >
              <div className="row box">
                <SearchIcon size={21} />
                <input
                  type="search"
                  aria-label="搜索在线书目"
                  placeholder="搜书名或作者"
                  maxLength={100}
                  enterKeyHint="search"
                  value={draft}
                  onChange={(e) => type(e.target.value)}
                />
              </div>
              <button
                className="primary"
                type="submit"
                aria-label="搜索书目"
                disabled={!q || pending || !ready}
              >
                搜索
              </button>
            </form>
            <div className="row filters">
              <Pick
                label="语言"
                value={filters.language}
                options={choices(
                  rows.map((b) => language(b.language)),
                  "全部语言",
                )}
                onChange={(language) => patchFilter({ language })}
              />
              <Pick
                label="格式"
                value={filters.format}
                options={{
                  "": "全部格式",
                  epub: "EPUB",
                  pdf: "PDF",
                  txt: "TXT",
                  cbz: "CBZ",
                  md: "MD",
                }}
                onChange={(format) => patchFilter({ format })}
              />
              <button
                className="flag"
                aria-pressed={filters.newOnly}
                onClick={() => patchFilter({ newOnly: !filters.newOnly })}
              >
                <span>✓</span>未入架
              </button>
              <button
                className="sort"
                aria-expanded={options}
                onClick={() => expand(!options)}
              >
                {filters.sort ? preferences[filters.sort] : "更多"}
                <ChevronDownIcon size={13} />
              </button>
              <div className="row shortcuts">
                <button
                  aria-label="搜索历史"
                  onClick={() => navigate("recent")}
                >
                  <ClockIcon size={19} />
                  历史
                </button>
                <button aria-label="添加任务" onClick={() => navigate("tasks")}>
                  <ListIcon size={19} />
                  {jobsLabel}
                </button>
              </div>
            </div>
            {options && (
              <div className="row filters extra">
                <Pick
                  label="版本排序"
                  value={filters.sort}
                  options={preferences}
                  onChange={(sort) => patchFilter({ sort })}
                />
                <Pick
                  label="年份"
                  value={filters.year}
                  options={choices(
                    rows.map((b) => b.year),
                    "全部年份",
                  )}
                  onChange={(year) => patchFilter({ year })}
                />
                <Pick
                  label="文件大小"
                  value={filters.size}
                  options={{
                    "": "全部大小",
                    1: "≤ 1 MB",
                    5: "≤ 5 MB",
                    20: "≤ 20 MB",
                    80: "≤ 80 MB",
                  }}
                  onChange={(size) => patchFilter({ size })}
                />
              </div>
            )}
          </div>
          {account && !ready && (
            <div className="notice">
              {mode === "paused"
                ? "自动登录已暂停，搜索结果已保留。"
                : mode === "unbound"
                  ? "绑定账号后即可在线搜索"
                  : "请检查书源账号设置"}
              <button onClick={() => navigate("account")}>查看账号</button>
            </div>
          )}
          <div className="results">
            <div
              className="bf-list bk-online"
              ref={listEl}
              onScroll={(e) => (scroll.current = e.currentTarget.scrollTop)}
              aria-label="搜索结果"
              tabIndex={0}
            >
              <div className="summary">
                {pending ? (
                  <b role="status">正在查找…</b>
                ) : term ? (
                  <span>
                    <b>{term.length > 14 ? term.slice(0, 14) + "…" : term}</b> ·{" "}
                    {visible.length === rows.length
                      ? rows.length
                      : visible.length + "/" + rows.length}{" "}
                    个版本
                  </span>
                ) : (
                  <b>在线找书</b>
                )}
                {changes && (
                  <button onClick={() => patchFilter(defaults)}>
                    清除筛选
                  </button>
                )}
                {rows.length > 0 && (
                  <button
                    className="batch"
                    onClick={() => (batch ? clearSelection() : batching(true))}
                  >
                    {batch ? "取消多选" : "多选"}
                  </button>
                )}
                <div className="row compact-tools">
                  <button
                    aria-label="搜索历史"
                    onClick={() => navigate("recent")}
                  >
                    <ClockIcon size={17} />
                  </button>
                  <button
                    aria-label="添加任务"
                    onClick={() => navigate("tasks")}
                  >
                    <ListIcon size={17} />
                    {running || ""}
                  </button>
                </div>
              </div>
              {!term && !pending && historyBox}
              {term && !visible.length && !pending && (
                <div className="empty">
                  {rows.length
                    ? "当前已加载的版本没有匹配项，可清除筛选或继续加载。"
                    : "没有找到相关版本，试试作者名或原文书名。"}
                </div>
              )}
              {visible.map((b) => (
                <Edition key={b.key} book={b} ui={ui} />
              ))}
              {paging.more && (
                <button
                  className="more"
                  disabled={pending || !ready}
                  onClick={() => search(term, paging.page + 1)}
                >
                  加载更多版本
                  <ChevronDownIcon size={16} />
                </button>
              )}
              <div className="bk-zlinks">
                {q && (
                  <a
                    className="outside"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={origin + "/s/" + encodeURIComponent(q)}
                  >
                    去 Z-Library 搜索 <ExternalLinkIcon size={15} />
                  </a>
                )}
                <button onClick={() => navigate("import")}>从文件导入</button>
              </div>
            </div>
            <aside className="info" ref={details} aria-label="版本详情">
              {chosen ? (
                <Edition ui={ui} book={chosen} detail />
              ) : (
                <div className="empty">
                  <BookOpenIcon size={58} />
                  <h3>选择心仪的版本</h3>
                  <p>输入书名或作者，搜索后在这里查看版本详情。</p>
                </div>
              )}
            </aside>
          </div>
          {batch && (
            <div className="bar row between">
              <span>已选 {selectedRows.length} 本</span>
              <button
                className="primary"
                disabled={
                  queue.sending ||
                  selectedRows.length === 0 ||
                  selectedRows.length > 25
                }
                onClick={() => enqueue(selectedRows)}
              >
                {selectedRows.length > 25 ? "一次最多 25 本" : "加入队列"}
              </button>
            </div>
          )}
        </div>
      ) : (
        <div key={screen} className="sub">
          {screen === "account" && (
            <Binding api={api} account={account} changed={changed} />
          )}
          {screen === "recent" && historyBox}
          {screen === "detail" &&
            (shown ? (
              <Edition ui={ui} book={shown} detail />
            ) : (
              <p>书目已更新，请返回列表选择。</p>
            ))}
          {screen === "similar" && (
            <div className="settings">
              <h3>可能是同一本书的不同版本</h3>
              <p>书名和作者相近，已入架的版本可以直接打开。</p>
              {books
                .filter((b) => similar.some((item) => sameBook(b, item)))
                .map((b) => (
                  <button
                    key={b.id}
                    className="pale"
                    onClick={() => read(b.id)}
                  >
                    阅读《{b.title}》 · {b.kind.toUpperCase()}
                  </button>
                ))}
              <p>这次选择了以下版本</p>
              {similar.map((b) => (
                <p key={b.key}>
                  {[b.title, b.publisher, b.year, b.format.toUpperCase()]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              ))}
              <button
                className="primary"
                disabled={queue.sending}
                onClick={() => enqueue(similar, true)}
              >
                仍然添加
              </button>
              <button onClick={back}>取消</button>
            </div>
          )}
          {screen === "tasks" && (
            <div className="settings">
              <div className="row between">
                <b>按顺序加入书架</b>
                <button
                  disabled={queue.sending}
                  onClick={() => queue.sync({ clear: true })}
                >
                  <TrashIcon size={16} />
                  清理记录
                </button>
              </div>
              <p>收起找书后继续添加。失败的下载不会自动重试。</p>
              {!queue.jobs.length && <p>还没有添加任务</p>}
              {queue.jobs.map((j) => (
                <div key={j.book.key} className="task">
                  <div className="row between">
                    <strong>{j.book.title}</strong>
                    <span>
                      {
                        {
                          waiting: "排队中",
                          running: "添加中",
                          done: "已完成",
                          failed: "失败",
                        }[j.state]
                      }
                    </span>
                  </div>
                  <small>
                    {[
                      j.book.format.toUpperCase(),
                      j.book.publisher,
                      j.book.year,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                  {j.message && <p>{j.message}</p>}
                  {j.state === "waiting" && (
                    <button onClick={() => queue.sync({ cancel: j.book.key })}>
                      取消排队
                    </button>
                  )}
                  {owned(j.book) ? (
                    <button className="pale" onClick={() => read(j.book.key)}>
                      打开阅读
                    </button>
                  ) : (
                    j.state === "failed" &&
                    (expired(j.book) || j.refresh ? (
                      <button onClick={() => openJob(j.book)}>重新查找</button>
                    ) : (
                      <button
                        disabled={queue.sending}
                        onClick={() => enqueue([j.book], true)}
                      >
                        重试
                      </button>
                    ))
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
