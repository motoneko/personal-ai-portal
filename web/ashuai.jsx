import React, { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "animal-island-ui";
import {
  BookOpenIcon,
  BookmarkIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ExternalLinkIcon,
  SearchIcon,
  ShuffleIcon,
  SortIcon,
} from "naive-icons";
import Reader from "./ashuai-reader.jsx";
import "./ashuai.css";

const books = { volumes: "单行本", issues: "连载版" };
const supplement = (item) => item?.id.startsWith("n");
const source = (book) =>
  "https://www.guazimanhua.com/comic.php?id=" +
  (book === "volumes" ? "10755" : "15351");
const chapterKey = (item) => item.book + "/" + item.id;
const positionKey = (item) =>
  chapterKey(item) + "/" + (item.bookmark ? item.page : 0);
const volume = (c) => Number(c.title.match(/\d+/)?.[0]);
const route = () => {
  const m = location.hash.match(/^#(volumes|issues)\/(n?\d{1,12})\/(\d{1,3})$/);
  return m && { book: m[1], id: m[2], page: Math.max(1, Number(m[3])) };
};

// Original stationery artwork. No third-party images load on the shelf.
function Notebook() {
  return (
    <svg
      className="ash-art"
      viewBox="0 0 310 220"
      aria-hidden="true"
      fill="none"
      stroke="#60462c"
      strokeWidth="4"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <defs>
        <pattern
          id="ashDots"
          width="9"
          height="9"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="4" cy="4" r="1.6" stroke="none" fill="#e5a03c" />
        </pattern>
      </defs>
      <ellipse
        cx="162"
        cy="193"
        rx="116"
        ry="13"
        fill="#795323"
        opacity=".13"
        stroke="none"
      />
      <g transform="rotate(-13 148 118)">
        <rect x="66" y="40" width="132" height="145" rx="10" fill="#63b59e" />
        <path d="M79 48v124h111" stroke="#f5f0c1" strokeWidth="6" />
      </g>
      <g transform="rotate(9 160 116)">
        <rect x="93" y="24" width="134" height="166" rx="9" fill="#e99650" />
        <rect x="93" y="22" width="131" height="162" rx="8" fill="#fff8dc" />
        <path d="M106 179h111" strokeWidth="2" stroke="#cfa96e" />
        <rect x="90" y="15" width="134" height="156" rx="9" fill="#ffcf58" />
        <rect
          x="102"
          y="23"
          width="114"
          height="140"
          rx="7"
          stroke="none"
          fill="url(#ashDots)"
        />
        <path d="M103 17v151" strokeWidth="3" />
        <path d="M133 14v32l10-6 9 6V14z" fill="#ed7054" strokeWidth="3" />
        <path
          d="M126 69l-11-16 26 9 12-15 12 12 24-16-3 22 28 6-12 20 10 20-19 5 1 21-25-10-14 11-9-11-25 10 5-20-16-15 9-13-9-16z"
          fill="#fff9e4"
          strokeWidth="3"
        />
        <text
          x="159"
          y="107"
          textAnchor="middle"
          fill="#60462c"
          strokeWidth="1.8"
          fontSize="36"
          fontWeight="900"
        >
          阿衰
        </text>
        <path d="M161 151h40M198 28l7 2" strokeWidth="5" stroke="#fff9e4" />
      </g>
      <g transform="rotate(34 252 139)">
        <path
          d="M244 87q0-5 5-5h8q5 0 5 5v92l-9 18-9-18z"
          fill="#efa273"
          strokeWidth="3"
        />
        <path d="M244 97h18v10h-18z" fill="#fff7e1" strokeWidth="3" />
        <path d="M247 110v67h12v-67z" fill="#e66a52" stroke="none" />
        <path d="M245 179h16l-8 18z" fill="#ffefc7" strokeWidth="3" />
      </g>
      <path
        d="M52 19l6 15 15 5-15 6-6 16-6-16-15-6 15-5z"
        fill="#ffdf67"
        strokeWidth="3"
      />
      <path
        d="M263 32l9-12m-6 26 20-3m-19 16 10 6M26 130l-12-5m17-8-7-11"
        stroke="#dc7651"
        strokeWidth="5"
      />
      <circle cx="47" cy="179" r="6" fill="#79bda2" strokeWidth="3" />
    </svg>
  );
}

function issueRange(items) {
  const numbers = items.map(volume).filter(Number.isFinite);
  return numbers.length
    ? [...new Set([numbers[0], numbers.at(-1)])].join("–")
    : "番外";
}

function missingNumbers(items) {
  const gaps = [];
  for (let i = 1; i < items.length; i++) {
    const prev = volume(items[i - 1]),
      next = volume(items[i]);
    if (next > prev + 1)
      gaps.push(next === prev + 2 ? prev + 1 : prev + 1 + "–" + (next - 1));
  }
  return gaps.join("、");
}

function Shelf({
  book,
  list,
  read,
  marks,
  onOpen,
  initial,
  range,
  onRange,
  compact = false,
}) {
  const volumes = book === "volumes";
  const more = list.filter(supplement);
  const original = list.filter((c) => !supplement(c));
  const [drawerPart, setDrawerPart] = useState(null);
  const part = compact ? drawerPart : range;
  const extended =
    !original.length || (more.length > 0 && (part ?? initial?.startsWith("n")));
  const section = extended ? more : original;
  const byVolume = volumes && !extended;
  const per = byVolume ? 5 : 20;
  const bucket = (id) =>
    Math.max(0, Math.floor(section.findIndex((c) => c.id === id) / per));
  const [group, setGroup] = useState(null);
  const [query, setQuery] = useState("");
  const [reverse, setReverse] = useState(false);
  const term = query.trim().replace(/^第|[卷册期话]$/g, "");
  const matches = list.filter(
    (c) =>
      !term ||
      (/^\d+$/.test(term)
        ? volume(c) === Number(term)
        : c.title.includes(term)),
  );
  const chunks = Math.ceil(section.length / per);
  const selected = Math.min(group ?? bucket(initial), chunks - 1);
  const items = term
    ? matches
    : section.slice(selected * per, selected * per + per);
  const gaps = missingNumbers(more);
  const rows = reverse ? items.slice().reverse() : items;
  const current = useRef();
  useEffect(() => {
    const node = current.current;
    if (node) node.parentNode.scrollLeft = node.offsetLeft - 12;
  }, [selected, term, reverse, extended]);
  return (
    <>
      {!!more.length && !!original.length && (
        <div className="ash-parts" aria-label="选择阅读范围">
          {[false, true].map((isMore) => (
            <button
              key={String(isMore)}
              aria-pressed={!term && !!extended === isMore}
              onClick={() => {
                if (compact) setDrawerPart(isMore);
                else onRange(isMore);
                setGroup(null);
                setQuery("");
                setReverse(false);
              }}
            >
              {isMore
                ? volumes
                  ? "后续节选"
                  : "后续连载"
                : volumes
                  ? "分卷阅读"
                  : "早期连载"}
              <small>
                {isMore
                  ? volumes
                    ? more.length + " 册"
                    : issueRange(more)
                  : volumes
                    ? new Set(original.map(volume)).size + " 卷"
                    : issueRange(original)}
              </small>
            </button>
          ))}
        </div>
      )}
      {extended && !term && (
        <p className="ash-source-note">
          {volumes ? "这些册只收录部分页面。" : "连载沿用来源期号。"}
          {gaps && "第 " + gaps + (volumes ? " 册" : " 期") + "暂缺。"}
        </p>
      )}
      <div className="ash-filter">
        <label>
          <SearchIcon size={19} />
          <input
            type="search"
            placeholder={volumes ? "搜索卷号或册号" : "搜索期数或篇名"}
            aria-label="查找章节"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          type="button"
          aria-pressed={reverse}
          onClick={() => {
            setGroup(reverse ? 0 : chunks - 1);
            setReverse((v) => !v);
          }}
        >
          <SortIcon size={18} />
          {reverse ? "倒序" : "正序"}
        </button>
      </div>
      {!term && chunks > 1 && (
        <div className="ash-groups" aria-label="选择分组">
          {Array.from({ length: chunks }, (_, idx) => {
            const i = reverse ? chunks - 1 - idx : idx;
            const entries = section.slice(i * per, i * per + per);
            const label = byVolume
              ? "第 " + volume(entries[0]) + " 卷"
              : issueRange(entries);
            return (
              <button
                key={i}
                ref={selected === i ? current : null}
                aria-pressed={selected === i}
                onClick={() => setGroup(i)}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
      {!rows.length && (
        <p className="ash-empty">没有找到这一篇，试试其他数字。</p>
      )}
      <div className={"ash-entries" + (compact ? " compact" : "")}>
        {rows.map((c) => {
          const r = read(c),
            marked = marks.some((m) => m.id === c.id);
          return (
            <button
              key={c.id}
              className="ash-entry"
              aria-current={initial === c.id ? "true" : undefined}
              onClick={() => onOpen(c, r)}
            >
              <span>{c.title}</span>
              {volumes && supplement(c) && <small>节选</small>}
              {marked && <BookmarkIcon size={15} />}
              {r && (
                <small>
                  {r.page === r.total ? (
                    <>
                      <CheckIcon size={15} />
                      末页
                    </>
                  ) : (
                    "第 " + r.page + " 页"
                  )}
                </small>
              )}
              {r && <i style={{ width: (r.page * 100) / r.total + "%" }} />}
            </button>
          );
        })}
      </div>
      {!term && chunks > 1 && (
        <div className="ash-browse">
          {[-1, 1].map((step) => {
            const to = selected + step * (reverse ? -1 : 1);
            return (
              <button
                key={step}
                disabled={to < 0 || to >= chunks}
                onClick={() => setGroup(to)}
              >
                {step < 0 && <ChevronLeftIcon size={18} />}
                {step < 0 ? "上" : "下"}一{byVolume ? "卷" : "组"}
                {step > 0 && <ChevronRightIcon size={18} />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

export default function Ashuai({ api, onShelf }) {
  const [reading, setReading] = useState(route);
  const [book, setBook] = useState(() => reading?.book || "volumes");
  const [saved, setSaved] = useState([]);
  const [catalogs, setCatalogs] = useState({});
  const [range, setRange] = useState(null);
  const [version, setVersion] = useState(0);
  const [markedTab, setMarkedTab] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [ready, setReady] = useState(false);
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    const cancel = new AbortController();
    api("ashuai/state", { signal: cancel.signal })
      .then((items) => {
        if (cancel.signal.aborted) return;
        setSaved(items);
        const latest = items.find((m) => !m.bookmark);
        const current = route();
        if (!current && latest) setBook(latest.book);
        if (current) {
          const resume = items.find(
            (m) =>
              !m.bookmark &&
              chapterKey(m) === chapterKey(current) &&
              m.page === current.page,
          );
          if (resume) setReading({ ...current, fraction: resume.fraction });
        }
      })
      .catch(() => {
        if (!cancel.signal.aborted) setSyncError("暂时无法读取上次进度");
      })
      .finally(() => {
        if (!cancel.signal.aborted) setReady(true);
      });
    const back = () => {
      const p = route();
      setRange(null);
      if (p) setBook(p.book);
      setReading(p);
    };
    window.addEventListener("popstate", back);
    return () => {
      cancel.abort();
      window.removeEventListener("popstate", back);
    };
  }, [api]);
  useEffect(() => {
    const controller = new AbortController();
    for (const key of [...Object.keys(books), "more"]) {
      api("ashuai/" + key, { signal: controller.signal })
        .then((items) => {
          if (!controller.signal.aborted)
            setCatalogs((old) => ({ ...old, [key]: items }));
        })
        .catch(() => {
          if (!controller.signal.aborted)
            setCatalogs((old) => ({ ...old, [key]: null }));
        });
    }
    return () => controller.abort();
  }, [api, version]);
  const save = useCallback(
    (p) => {
      const item = { ...p, changed: Date.now() };
      setSaved((old) => {
        const rest = old.filter((o) => positionKey(o) !== positionKey(item));
        return item.remove ? rest : [item, ...rest];
      });
      writes.current = writes.current
        .then(() =>
          api("ashuai/state", { method: "POST", body: item, keepalive: true }),
        )
        .then(() => setSyncError(""))
        .catch(() => setSyncError("进度同步失败，请检查网络"));
    },
    [api],
  );
  function open(c, pos, edition = book) {
    const item = {
      book: edition,
      id: c.id,
      page: pos?.page || 1,
      fraction: pos?.fraction || 0,
    };
    const hash = "#" + chapterKey(item) + "/" + item.page;
    if (!reading) history.pushState({ ashuai: true }, "", hash);
    else history.replaceState(history.state, "", hash);
    setBook(edition);
    setRange(supplement(c));
    setReading(item);
  }
  function close() {
    if (history.state?.ashuai) history.back();
    else {
      history.replaceState(
        null,
        "",
        location.pathname + (onShelf ? "#read/ashuai" : ""),
      );
      setReading(null);
    }
  }
  const library = {};
  for (const key of Object.keys(books)) {
    const original = catalogs[key];
    const extras = catalogs.more?.[key] || [];
    library[key] =
      original?.length || extras.length
        ? [...(original || []), ...extras]
        : original === null && catalogs.more !== undefined
          ? null
          : undefined;
  }
  const list = library[book];
  const selected =
    range == null ? list : list?.filter((c) => supplement(c) === range);
  const choices = selected?.length ? selected : list;
  const unavailable = catalogs[book] === null || catalogs.more === null;
  const latest = saved.find(
    (m) =>
      !m.bookmark && m.book === book && choices?.some((c) => c.id === m.id),
  );
  const marks = saved.filter((m) => m.bookmark);
  const find = (m) => library[m.book]?.find((c) => c.id === m.id);
  const start = latest ? find(latest) : choices?.[0];
  const read = (c) =>
    saved.find((m) => !m.bookmark && m.book === book && m.id === c.id);
  const chapter = reading && find(reading);
  const shelf = (compact, onOpen = open) => (
    <Shelf
      key={book}
      book={book}
      list={list}
      marks={marks.filter((m) => m.book === book)}
      read={read}
      initial={reading?.id || latest?.id}
      range={range}
      onRange={setRange}
      onOpen={onOpen}
      compact={compact}
    />
  );
  const retry = () => {
    setCatalogs({});
    setVersion((v) => v + 1);
  };
  if (!ready)
    return (
      <p role="status" className="ash-empty">
        正在打开漫画书架…
      </p>
    );
  return (
    <section className="ash">
      <div className="ash-shelf-link">
        <a
          href="/books/"
          onClick={(e) => {
            if (onShelf && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
              e.preventDefault();
              onShelf();
            }
          }}
        >
          <ChevronLeftIcon size={19} />
          栖站书架
        </a>
        <a href="/books/?import=ashuai">导入我的单行本</a>
      </div>
      <div className="ash-hero">
        <div className="ash-intro">
          <div className="ash-kicker">
            <BookOpenIcon size={19} />
            课间漫画屋
          </div>
          <h1>阿衰漫画</h1>
          <p>
            猫小乐 <span>✦</span> 校园喜剧
          </p>
        </div>
        <Notebook />
        <div className="ash-start">
          {start && (
            <strong>
              {books[book]} · {start.title}
              {latest ? " · 第 " + latest.page + " 页" : ""}
            </strong>
          )}
          <div>
            <Button
              type="primary"
              icon={<BookOpenIcon size={21} />}
              disabled={!start}
              onClick={() => open(start, latest)}
            >
              {latest ? "继续阅读" : "开始阅读"}
            </Button>
            <button
              className="ash-random"
              disabled={!choices}
              onClick={() =>
                open(choices[Math.floor(Math.random() * choices.length)])
              }
            >
              <ShuffleIcon size={18} />
              随机一篇
            </button>
          </div>
        </div>
      </div>
      {syncError && <p role="alert">{syncError}</p>}
      <div className="ash-shelf">
        <div className="ash-tabs">
          {Object.entries(books).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={!markedTab && key === book}
              onClick={() => {
                setMarkedTab(false);
                if (key !== book) setRange(null);
                setBook(key);
              }}
            >
              {label}
            </button>
          ))}
          <button aria-pressed={markedTab} onClick={() => setMarkedTab(true)}>
            <BookmarkIcon size={18} />
            书签{marks.length > 0 ? " " + marks.length : ""}
          </button>
        </div>
        {markedTab ? (
          marks.length ? (
            <div className="ash-marks">
              {marks.map((m) => (
                <div key={positionKey(m)}>
                  <button
                    disabled={!find(m)}
                    onClick={() => open(find(m), m, m.book)}
                  >
                    <BookmarkIcon size={18} />
                    {books[m.book]} · {find(m)?.title || "目录暂不可用"} · 第{" "}
                    {m.page} 页
                  </button>
                  <button
                    aria-label="移除书签"
                    onClick={() => save({ ...m, remove: true })}
                  >
                    <CloseIcon size={18} />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="ash-empty">
              读到喜欢的地方，轻点右上角的书签就能收藏这一页。
            </p>
          )
        ) : list ? (
          <>
            <div className="ash-head">
              <h2>章节目录</h2>
              <span>
                {book === "volumes" && !catalogs.more?.volumes?.length
                  ? new Set(list.map(volume)).size + " 卷 · "
                  : ""}
                {list.length} 篇
              </span>
            </div>
            {unavailable && (
              <p className="ash-source-note" role="status">
                {catalogs[book] === null ? "原目录" : "后续目录"}暂时无法加载。
                <button onClick={retry}>重试</button>
              </p>
            )}
            {shelf(false)}
            {book === "volumes" && (
              <p className="ash-editions">
                <a
                  target="_blank"
                  rel="noopener noreferrer"
                  href="https://www.megbook.com.hk/mall/detail.jsp?proID=4093532"
                >
                  第 70 册出版书目 <ExternalLinkIcon size={15} />
                </a>{" "}
                · 已出版至少 70
                册。这里仅列出可读内容，可将自有文件导入「阿衰」分类。
              </p>
            )}
          </>
        ) : list === null ? (
          <div role="alert" className="ash-empty">
            暂时无法加载目录。<button onClick={retry}>重新加载</button>
          </div>
        ) : (
          <p className="ash-empty" role="status">
            正在整理目录…
          </p>
        )}
      </div>
      <p className="ash-attribution">
        目录与图片来自{" "}
        <a href={source(book)} target="_blank" rel="noopener noreferrer">
          瓜子漫画 <ExternalLinkIcon size={15} />
        </a>{" "}
        和{" "}
        <a
          href="https://www.yiningguanggao.com/99comic/art133657/"
          target="_blank"
          rel="noopener noreferrer"
        >
          99 漫画 <ExternalLinkIcon size={15} />
        </a>{" "}
        · 两版部分内容可能重复
      </p>
      {reading &&
        (chapter ? (
          <Reader
            key={chapterKey(reading)}
            api={api}
            chapter={chapter}
            book={book}
            label={books[book]}
            initial={reading}
            list={list}
            marks={marks.filter((m) => m.book === book && m.id === chapter.id)}
            save={save}
            onClose={close}
            open={open}
            shelf={shelf}
            syncError={syncError}
          />
        ) : (
          catalogs[supplement(reading) ? "more" : book] !== undefined && (
            <div className="ash-empty">
              这一篇暂不可用。<button onClick={close}>返回书架</button>
            </div>
          )
        ))}
    </section>
  );
}
