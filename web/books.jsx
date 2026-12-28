import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  lazy,
  Suspense,
} from "react";
import { Button } from "animal-island-ui";
import {
  UploadIcon,
  SearchIcon,
  CloseIcon,
  MoreVerticalIcon,
  ArchiveIcon,
  BookOpenIcon,
  DownloadIcon,
  TrashIcon,
  CheckIcon,
  LeafIcon,
} from "naive-icons";
import Cover from "./book-covers.jsx";
import Search from "./book-search.jsx";
import "./books.css";
const Reader = lazy(() => import("./book-reader.jsx"));
const Comic = lazy(() => import("./ashuai.jsx"));
const builtIn = (b) => b.kind === "comic";
const selectedBook = () =>
  /^#(volumes|issues)\//.test(location.hash)
    ? "ashuai"
    : location.hash.match(/^#read\/([a-z0-9]+)$/)?.[1];
const percent = (b) =>
  !b.total
    ? 0
    : Math.min(100, Math.floor((100 * (b.page - 1 + b.fraction)) / b.total));
const format = (b) => (b.kind === "comic" ? "连载漫画" : b.kind.toUpperCase());

function Panel({ title, onClose, children, toolbar }) {
  const ref = useRef();
  useLayoutEffect(() => {
    const d = ref.current;
    const check = () => {
      if (document.documentElement.hasAttribute("data-session-pending"))
        d.close();
      else if (!d.open) d.showModal();
    };
    const guard = new MutationObserver(check);
    guard.observe(document.documentElement, {
      attributeFilter: ["data-session-pending"],
    });
    check();
    return () => {
      guard.disconnect();
      d.close();
    };
  }, []);
  return (
    <dialog
      className={toolbar ? "bk-panel bf" : "bk-panel"}
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (!toolbar && e.target === ref.current) onClose();
      }}
    >
      <section>
        {toolbar || (
          <header>
            <h2>{title}</h2>
            <button aria-label="关闭" onClick={onClose}>
              <CloseIcon size={22} />
            </button>
          </header>
        )}
        {children}
      </section>
    </dialog>
  );
}

function Edit({ book, api, reload, close, shelves }) {
  const [b, set] = useState(book),
    [err, error] = useState(""),
    [sending, busy] = useState(false),
    [confirm, ask] = useState(false);
  async function post(action, body) {
    busy(true);
    try {
      await api("books/" + book.id + "/" + action, { method: "POST", body });
      await reload();
      close();
    } catch (e) {
      error(e.message);
      busy(false);
    }
  }
  return (
    <Panel title={confirm ? "移除藏书" : "整理藏书"} onClose={close}>
      {confirm ? (
        <>
          <p>
            将永久删除《{b.title}
            》的原文件和阅读记录。只想暂时收起来，可以使用归档。
          </p>
          <div className="bk-ops">
            <button onClick={() => ask(false)}>取消</button>
            <button
              className="bk-danger"
              disabled={sending}
              onClick={() => post("remove", { id: b.id })}
            >
              确认删除
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            post("edit", b);
          }}
        >
          {Object.entries({ title: "书名", author: "作者", shelf: "分类" }).map(
            ([key, label]) => (
              <label key={key}>
                {label}
                <input
                  value={b[key]}
                  maxLength={{ title: 120, author: 60, shelf: 32 }[key]}
                  required={key !== "author"}
                  list={key === "shelf" ? "shelf-options" : undefined}
                  placeholder={key === "shelf" ? "选择或输入新分类" : "可选"}
                  onChange={(e) => set({ ...b, [key]: e.target.value })}
                />
              </label>
            ),
          )}
          <datalist id="shelf-options">
            {shelves.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <div className="bk-ops">
            <button
              type="button"
              disabled={sending}
              onClick={() => post("edit", { ...b, archived: !b.archived })}
            >
              <ArchiveIcon size={18} />
              {b.archived ? "恢复到书架" : "归档"}
            </button>
            {!builtIn(b) && (
              <>
                <a
                  href={"/portal-api/books/" + b.id + "/file"}
                  download={b.title + "." + b.kind}
                >
                  <DownloadIcon size={18} />
                  原文件
                </a>
                <button
                  className="bk-danger"
                  type="button"
                  onClick={() => ask(true)}
                >
                  <TrashIcon size={17} />
                  删除
                </button>
              </>
            )}
          </div>
          <Button
            type="primary"
            htmlType="submit"
            disabled={sending}
            icon={<CheckIcon size={18} />}
          >
            保存更改
          </Button>
        </form>
      )}
      {err && <p role="alert">{err}</p>}
    </Panel>
  );
}

function Import({ reload, close, ashuai }) {
  const [busy, work] = useState(false),
    [message, notify] = useState(""),
    [over, setOver] = useState(false);
  const input = useRef();
  async function add(files) {
    if (!files.length || busy) return;
    work(true);
    const errors = [];
    let count = 0;
    for (const file of files) {
      notify(
        "正在导入 " + file.name + "（" + ++count + "/" + files.length + "）",
      );
      try {
        if (file.size > 80 * 1024 * 1024) throw new Error("超过 80 MB");
        const res = await fetch("/portal-api/books/import", {
          method: "POST",
          body: file,
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Book-Name": encodeURIComponent(file.name),
            ...(ashuai ? { "X-Book-Series": "ashuai" } : {}),
          },
        });
        if (res.status === 401)
          window.dispatchEvent(new Event("portal-session-expired"));
        if (!res.ok)
          throw new Error(
            (await res.json().catch(() => ({}))).error || "上传失败",
          );
      } catch (e) {
        errors.push(file.name + " · " + e.message);
      }
    }
    await reload();
    work(false);
    if (errors.length) {
      notify(errors.join("\n"));
      input.current.value = "";
    } else close();
  }
  return (
    <Panel
      title={ashuai ? "导入阿衰单行本" : "导入电子书"}
      onClose={() => {
        if (!busy) close();
      }}
    >
      <input
        type="file"
        hidden
        multiple
        ref={input}
        aria-label="选择电子书"
        accept=".txt,.md,.pdf,.epub,.cbz"
        onChange={(e) => add(Array.from(e.target.files))}
      />
      <button
        className={"bk-drop" + (over ? " over" : "")}
        disabled={busy}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(Array.from(e.dataTransfer.files));
        }}
        onClick={() => input.current.click()}
      >
        <UploadIcon size={32} />
        <b>{busy ? "正在放上书架…" : "选择文件或拖到这里"}</b>
        <span>EPUB · PDF · TXT · MD · CBZ</span>
      </button>
      <p>
        上传到栖站的私人书架，可多选。单本最大 80 MB，文本书最大 8
        MB。请使用有权阅读的无加密文件。
        {ashuai ? "导入后自动归入「阿衰」。" : ""}
      </p>
      {message && <p role="status">{message}</p>}
    </Panel>
  );
}

function Opening({ target, done }) {
  const ref = useRef();
  useLayoutEffect(() => {
    const el = ref.current,
      r = el.getBoundingClientRect(),
      a = target.rect;
    const x = a.left + a.width / 2 - r.left - r.width / 2,
      y = a.top + a.height / 2 - r.top - r.height / 2;
    const anim = el.animate(
      [
        {
          transform:
            "translate(" +
            x +
            "px," +
            y +
            "px) scale(" +
            a.width / r.width +
            ")",
          easing: "cubic-bezier(.2,.8,.25,1)",
        },
        {
          transform: "translate(0,0) scale(1)",
          offset: 0.37,
          easing: "ease-out",
        },
        { transform: "translate(45%,0) scale(1)", offset: 0.91 },
        { transform: "translate(45%,0) scale(1.02)" },
      ],
      { duration: 800, fill: "both" },
    );
    const timer = setTimeout(done, 800);
    return () => {
      clearTimeout(timer);
      anim.cancel();
    };
  }, []);
  return (
    <div className="bk-opening" aria-hidden="true">
      <div ref={ref} className="bk-fly">
        <div className="bk-copy">
          <b>{target.b.title}</b>
          <i />
          <i />
          <i />
          <i />
          <i />
        </div>
        {[2, 1, 0].map((n) => (
          <div className="bk-turn" style={{ "--n": n }} key={n}>
            {n === 0 && <Cover book={target.b} />}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Books({ api }) {
  const specific =
    new URLSearchParams(location.search).get("import") === "ashuai";
  const [books, setBooks] = useState(null),
    [err, error] = useState(""),
    [modal, show] = useState(specific ? "add" : null);
  const [query, search] = useState(""),
    [filter, setFilter] = useState("全部"),
    [shelf, setShelf] = useState("");
  const [finder, setFinder] = useState(() => history.state?.finder ?? null);
  const [jobCount, jobs] = useState(0);
  const seed = useRef(null);
  function navigate(screen, key) {
    const next = { screen, key, level: (finder?.level || 0) + 1 };
    history.pushState({ finder: next }, "", "#find");
    setFinder(next);
  }
  function find(carry = false) {
    seed.current = carry ? query.trim() : null;
    navigate("find");
  }
  function readFound(id) {
    history.pushState({ book: true }, "", "#read/" + id);
    setFinder(null);
    choose(id);
  }
  const [reading, choose] = useState(selectedBook),
    [opening, open] = useState(null);
  const comic = reading === "ashuai";
  const scroll = useRef(null);
  const [cols, columns] = useState(4),
    rack = useRef();
  const reload = useCallback(async () => {
    try {
      setBooks(await api("books"));
      error("");
    } catch (e) {
      error(e.message);
    }
  }, [api]);
  useEffect(() => {
    reload();
    function restore() {
      setFinder(history.state?.finder ?? null);
      choose(selectedBook());
      open(null);
      reload();
    }
    function resume(event) {
      if (event.persisted) restore();
    }
    window.addEventListener("popstate", restore);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("popstate", restore);
      window.removeEventListener("pageshow", resume);
    };
  }, [reload]);
  useLayoutEffect(() => {
    if (!rack.current || comic) return;
    const obs = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      columns(w < 535 ? 2 : w < 790 ? 3 : 4);
    });
    obs.observe(rack.current);
    return () => obs.disconnect();
  }, [!!books, comic]);
  useLayoutEffect(() => {
    if (comic) window.scrollTo(0, 0);
    else if (scroll.current !== null) {
      window.scrollTo(0, scroll.current);
      scroll.current = null;
    }
  }, [comic]);
  const close = () => {
    show(null);
    if (specific) history.replaceState(null, "", "/books/");
  };
  function start(b, node) {
    if (opening) return;
    const enter = () => {
      history.pushState({ book: true }, "", "#read/" + b.id);
      choose(b.id);
    };
    const animate =
      !matchMedia("(prefers-reduced-motion: reduce)").matches && !!node.animate;
    if (b.kind === "comic") scroll.current = window.scrollY;
    if (animate) {
      if (b.kind !== "comic") import("./book-reader.jsx").catch(() => {});
      open({
        b,
        rect: node.querySelector(".bk-cover").getBoundingClientRect(),
        go: () => {
          if (b.kind !== "comic") enter();
          open(null);
        },
      });
    }
    // Load the actual comic module and its catalog while the cover unfolds.
    if (!animate || b.kind === "comic") enter();
  }
  function leave() {
    if (history.state?.book) history.back();
    else {
      history.replaceState(null, "", location.pathname);
      choose(null);
      reload();
    }
  }
  if (!books)
    return (
      <p className="bk-empty" role="status">
        {err || "正在打开书架…"}
      </p>
    );
  const shelves = [...new Set(books.map((b) => b.shelf))].sort();
  const current = books.find((b) => b.id === reading && b.kind !== "comic");
  const visible = books.filter(
    (b) =>
      b.archived === (filter === "已归档") &&
      (!shelf || b.shelf === shelf) &&
      (filter !== "在读" || (b.opened > 0 && percent(b) < 100)) &&
      (filter !== "已读" || percent(b) === 100) &&
      [b.title, b.author, b.shelf, format(b)]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  if (filter === "在读") visible.sort((a, b) => b.opened - a.opened);
  else if (shelf || query.trim())
    visible.sort((a, b) =>
      a.title.localeCompare(b.title, "zh-CN", { numeric: true }),
    );
  const reset = () => {
    setFilter("全部");
    search("");
    setShelf("");
  };
  return (
    <>
      {comic ? (
        <div className="bk-comic">
          <Suspense
            fallback={
              <p className="bk-empty" role="status">
                正在翻开书本…
              </p>
            }
          >
            <Comic api={api} onShelf={leave} />
          </Suspense>
        </div>
      ) : (
        <section className="bk">
          <header className="bk-header">
            <div>
              <div className="bk-kicker">
                <LeafIcon size={18} />
                私人藏书室
              </div>
              <h1>栖站书架</h1>
            </div>
            <div className="bk-buttons">
              <button className="bk-online-btn" onClick={() => find()}>
                <SearchIcon size={18} />
                找书{jobCount > 0 ? " · " + jobCount + " 项添加中" : ""}
              </button>
              <Button
                type="primary"
                icon={<UploadIcon size={19} />}
                onClick={() => show("add")}
              >
                导入书籍
              </Button>
            </div>
          </header>
          <div className="bk-tools">
            <div className="bk-tabs">
              {["全部", "在读", "已读", "已归档"].map((label) => (
                <button
                  key={label}
                  aria-pressed={filter === label}
                  onClick={() => {
                    setFilter(label);
                    setShelf("");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="bk-find">
              <label>
                <SearchIcon size={19} />
                <input
                  type="search"
                  aria-label="查找藏书"
                  placeholder="书名、作者、分类"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Enter" &&
                      !e.nativeEvent.isComposing &&
                      query.trim()
                    )
                      find(true);
                  }}
                />
              </label>
              <select
                aria-label="按分类筛选"
                value={shelf}
                onChange={(e) => setShelf(e.target.value)}
              >
                <option value="">全部分类</option>
                {shelves.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
          </div>
          {err && <p role="alert">{err}</p>}
          <div className="bk-rack" ref={rack} style={{ "--columns": cols }}>
            {Array.from(
              { length: Math.ceil(visible.length / cols) },
              (_, i) => (
                <div className="bk-row" key={i}>
                  {visible.slice(i * cols, (i + 1) * cols).map((b) => (
                    <article className="bk-cell" key={b.id}>
                      <button
                        className="bk-open"
                        aria-label={"打开《" + b.title + "》"}
                        onClick={(e) => start(b, e.currentTarget)}
                      >
                        <span className="bk-spine">
                          <Cover book={b} />
                          {b.opened > 0 && (
                            <span className="bk-ribbon">
                              {percent(b) === 100
                                ? "读完"
                                : b.kind === "comic"
                                  ? "续读"
                                  : percent(b) + "%"}
                            </span>
                          )}
                        </span>
                      </button>
                      <div className="bk-caption">
                        <div>
                          <b>{b.title}</b>
                          <small>
                            {b.author || format(b)} · {b.shelf}
                          </small>
                        </div>
                        <button
                          aria-label={"整理《" + b.title + "》"}
                          onClick={() => show(b)}
                        >
                          <MoreVerticalIcon size={20} />
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              ),
            )}
            {!visible.length && (
              <div className="bk-empty">
                <BookOpenIcon size={34} />
                <p>
                  {filter === "已归档"
                    ? "这里还没有归档的书"
                    : "这里没有符合条件的书"}
                </p>
                {query.trim() ? (
                  <button onClick={() => find(true)}>在网上找这本书</button>
                ) : (
                  <button onClick={reset}>查看全部藏书</button>
                )}
              </div>
            )}
          </div>
          <div className="bk-count">共 {visible.length} 本 · 轻点封面阅读</div>
          <Search
            api={api}
            books={books}
            refresh={reload}
            Panel={Panel}
            view={finder}
            navigate={navigate}
            seed={seed}
            read={readFound}
            jobCount={jobs}
          />
          {modal === "add" || finder?.screen === "import" ? (
            <Import
              ashuai={specific}
              reload={reload}
              close={() => {
                if (finder?.screen === "import") {
                  history.back();
                  return;
                }
                reset();
                close();
              }}
            />
          ) : (
            modal && (
              <Edit
                book={modal}
                shelves={shelves}
                close={() => {
                  setShelf("");
                  close();
                }}
                api={api}
                reload={reload}
              />
            )
          )}
          {current && (
            <Suspense fallback={<p role="status">正在翻开书本…</p>}>
              <Reader key={current.id} book={current} api={api} close={leave} />
            </Suspense>
          )}
        </section>
      )}
      {opening && (
        <div className="bk bk-transition">
          <Opening target={opening} done={opening.go} />
        </div>
      )}
    </>
  );
}
