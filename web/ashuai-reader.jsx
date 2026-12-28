import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowLeftIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ListIcon,
  SettingsIcon,
} from "naive-icons";

function Page({ src, number, loaded, priority, source, hidden }) {
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  return (
    <div className="ash-paper" hidden={hidden} data-page={number}>
      {error ? (
        <div className="ash-trouble">
          <p>第 {number} 页未加载</p>
          <button
            onClick={() => {
              setAttempt((x) => x + 1);
              setError(false);
            }}
          >
            重试此页
          </button>
          {source}
        </div>
      ) : (
        <img
          key={attempt}
          src={src}
          alt={"第 " + number + " 页"}
          decoding="async"
          referrerPolicy="no-referrer"
          loading={priority === "auto" ? "lazy" : "eager"}
          fetchPriority={priority}
          onLoad={(e) => loaded(number, e.currentTarget)}
          onError={() => setError(true)}
        />
      )}
    </div>
  );
}

const preference = "qizhan.ashuai.view";
function getView() {
  try {
    return JSON.parse(localStorage.getItem(preference)) || {};
  } catch {
    return {};
  }
}

export default function Reader({
  api,
  book,
  label,
  chapter,
  initial,
  list,
  marks,
  open,
  onClose,
  shelf,
  save,
  syncError,
}) {
  const [view, setView] = useState(getView);
  const [bars, setBars] = useState(true);
  const [panel, setPanel] = useState("");
  const [pages, setPages] = useState();
  const [version, retry] = useState(0);
  const [page, setPage] = useState(initial.page);
  const box = useRef(),
    scroll = useRef(),
    touch = useRef(),
    swiped = useRef(0);
  const pos = useRef({ page: initial.page, fraction: initial.fraction || 0 });
  const pending = useRef(null),
    timer = useRef();
  const total = pages?.length || 0;
  const single = view.single;
  const index = list.findIndex((c) => c.id === chapter.id);
  const marked = marks.some((m) => m.page === page);
  const source = (
    <a
      href={
        chapter.id.startsWith("n")
          ? "https://www.yiningguanggao.com/99comic/art133657/cha" +
            chapter.id.slice(1) +
            ".html"
          : "https://www.guazimanhua.com/chapter.php?id=" + chapter.id
      }
      target="_blank"
      rel="noopener noreferrer"
    >
      去来源页查看 ↗
    </a>
  );

  useLayoutEffect(() => {
    const d = box.current;
    // A native modal would otherwise make the global session retry button inert.
    let offset = 0;
    const update = () => {
      if (document.documentElement.hasAttribute("data-session-pending")) {
        if (d.open) offset = scroll.current?.scrollTop || 0;
        d.close();
      } else if (!d.open) {
        d.showModal();
        // WebKit can focus the next-chapter button at the bottom on resume.
        if (scroll.current) scroll.current.scrollTop = offset;
      }
    };
    const watcher = new MutationObserver(update);
    watcher.observe(document.documentElement, {
      attributeFilter: ["data-session-pending"],
    });
    update();
    return () => {
      watcher.disconnect();
      d.close();
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    api("ashuai/" + book + "/" + chapter.id, { signal: controller.signal })
      .then(({ count, images }) => {
        if (!controller.signal.aborted)
          setPages(
            images ??
              Array.from(
                { length: count },
                (_, i) =>
                  "/portal-api/ashuai/" +
                  book +
                  "/" +
                  chapter.id +
                  "/" +
                  (i + 1),
              ),
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setPages(null);
      });
    return () => controller.abort();
  }, [api, book, chapter.id, version]);
  useEffect(() => {
    try {
      localStorage.setItem(preference, JSON.stringify(view));
    } catch {}
  }, [view]);

  function flush() {
    clearTimeout(timer.current);
    if (pending.current) save(pending.current);
    pending.current = null;
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) flush();
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [save]);

  function position() {
    return { book, id: chapter.id, total, ...pos.current };
  }
  function record(number, fraction) {
    pos.current = { page: number, fraction };
    setPage(number);
    const node = scroll.current.children[number - 1];
    if (!node?.dataset.loaded) return;
    const hash = "#" + book + "/" + chapter.id + "/" + number;
    if (location.hash !== hash) history.replaceState(history.state, "", hash);
    pending.current = position();
    clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  }
  // Anchor to the top of the readable area, independent of late image sizing.
  function align() {
    const area = scroll.current;
    if (!area || single || !area.clientHeight) return;
    const node = area.children[pos.current.page - 1];
    area.scrollTop =
      node.offsetTop -
      area.firstElementChild.offsetTop +
      node.offsetHeight * pos.current.fraction;
  }
  function jump(number, fraction = 0) {
    if (!total) return;
    record(Math.min(total, Math.max(1, number)), fraction);
    align();
  }
  useLayoutEffect(() => {
    if (total) jump(pos.current.page, single ? 0 : pos.current.fraction);
  }, [total, single]);
  useLayoutEffect(() => {
    if (!total || single) return;
    const observer = new ResizeObserver(align);
    observer.observe(scroll.current);
    return () => observer.disconnect();
  }, [total, single]);

  function loaded(number, img) {
    const node = img.parentElement;
    node.dataset.loaded = "true";
    node.style.aspectRatio = img.naturalWidth + " / " + img.naturalHeight;
    if (number <= pos.current.page) align();
    if (number === pos.current.page) record(number, pos.current.fraction);
  }
  function track() {
    const area = scroll.current;
    if (!total || single || !area || !area.clientHeight) return;
    const y = area.scrollTop + area.firstElementChild.offsetTop;
    let current = area.firstElementChild;
    for (const node of area.querySelectorAll("[data-page]")) {
      if (node.offsetTop > y + 1) break;
      current = node;
    }
    if (area.scrollTop + area.clientHeight >= area.scrollHeight - 1)
      current = area.querySelector("[data-page]:last-of-type");
    record(
      Number(current.dataset.page),
      Math.max(
        0,
        Math.min(0.999, (y - current.offsetTop) / current.offsetHeight),
      ),
    );
  }
  function move(step) {
    if (page + step >= 1 && page + step <= total) jump(page + step);
    else if (list[index + step])
      open(list[index + step], { page: step < 0 ? 300 : 1 });
  }
  useEffect(() => {
    function key(e) {
      if (
        panel ||
        !total ||
        e.target.matches("input,textarea") ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return;
      if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        move(e.key === "ArrowRight" ? 1 : -1);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function tap(e) {
    if (e.target.closest("button,a") || Date.now() - swiped.current < 350)
      return;
    const side = e.clientX / box.current.clientWidth;
    if (single && (side < 0.28 || side > 0.72)) move(side < 0.28 ? -1 : 1);
    else setBars((b) => !b);
  }
  function swipe(e) {
    if (
      !touch.current ||
      !single ||
      e.touches.length ||
      window.visualViewport?.scale > 1
    )
      return;
    const t = e.changedTouches[0],
      dx = t.clientX - touch.current.clientX,
      dy = t.clientY - touch.current.clientY;
    touch.current = null;
    if (Math.abs(dx) > 46 && Math.abs(dx) > 1.6 * Math.abs(dy)) {
      swiped.current = Date.now();
      move(dx < 0 ? 1 : -1);
    }
  }

  return (
    <dialog
      ref={box}
      className="ash-reader"
      aria-label="阿衰阅读器"
      onCancel={(e) => {
        e.preventDefault();
        panel ? setPanel("") : onClose();
      }}
    >
      {total > 0 ? (
        <div
          ref={scroll}
          tabIndex={-1}
          className={
            "ash-stream" + (single ? " single" : "") + (view.dim ? " dim" : "")
          }
          onScroll={track}
          onClick={tap}
          onTouchStart={(e) => {
            touch.current = e.touches.length === 1 ? e.touches[0] : null;
          }}
          onTouchEnd={swipe}
        >
          {pages.map((src, i) => (
            <Page
              key={i}
              hidden={single && page !== i + 1}
              src={src}
              number={i + 1}
              priority={
                page === i + 1
                  ? "high"
                  : i >= page - 2 && i < page + 3
                    ? "low"
                    : "auto"
              }
              loaded={loaded}
              source={source}
            />
          ))}
          {!single && (
            <button
              className="ash-next"
              onClick={() =>
                list[index + 1] ? open(list[index + 1]) : onClose()
              }
            >
              {list[index + 1]
                ? "下一篇 · " + list[index + 1].title
                : "读完了，返回书架"}
              <ChevronRightIcon size={20} />
            </button>
          )}
        </div>
      ) : pages === null ? (
        <div className="ash-trouble">
          <p>这一篇暂时打不开</p>
          <button
            onClick={() => {
              setPages(undefined);
              retry((v) => v + 1);
            }}
          >
            重新加载
          </button>
          {source}
        </div>
      ) : (
        <p className="ash-loading" role="status">
          正在翻开漫画…
        </p>
      )}
      {bars && (
        <>
          <div className="ash-bar ash-top">
            <button aria-label="返回书架" onClick={onClose}>
              <ArrowLeftIcon size={24} />
            </button>
            <strong>
              {label} · {chapter.title}
            </strong>
            <button
              aria-label={marked ? "移除书签" : "添加书签"}
              aria-pressed={marked}
              disabled={!total}
              onClick={() =>
                save({ ...position(), bookmark: true, remove: marked })
              }
            >
              <BookmarkIcon size={23} />
            </button>
            <button aria-label="阅读设置" onClick={() => setPanel("阅读设置")}>
              <SettingsIcon size={23} />
            </button>
          </div>
          <div className="ash-bar ash-bottom">
            <button aria-label="目录" onClick={() => setPanel("章节目录")}>
              <ListIcon size={23} />
            </button>
            <button
              aria-label="上一页"
              disabled={!total || (page === 1 && index === 0)}
              onClick={() => move(-1)}
            >
              <ChevronLeftIcon size={25} />
            </button>
            <input
              aria-label="跳转页码"
              type="range"
              min={1}
              max={total || 1}
              value={page}
              disabled={!total}
              onChange={(e) => jump(Number(e.target.value))}
            />
            <output>{total ? page + " / " + total : "—"}</output>
            <button
              aria-label="下一页"
              disabled={!total || (page === total && !list[index + 1])}
              onClick={() => move(1)}
            >
              <ChevronRightIcon size={25} />
            </button>
          </div>
        </>
      )}
      {syncError && (
        <span role="alert" className="ash-sync">
          {syncError}
        </span>
      )}
      {panel && (
        <div
          className="ash-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPanel("");
          }}
        >
          <div className="ash-sheet" role="region" aria-label={panel}>
            <div className="ash-head">
              <h2>{panel}</h2>
              <button aria-label="收起面板" onClick={() => setPanel("")}>
                <CloseIcon size={22} />
              </button>
            </div>
            {panel === "章节目录" ? (
              shelf(true, (c, r) => {
                setPanel("");
                if (c.id !== chapter.id) open(c, r);
              })
            ) : (
              <>
                <div className="ash-tabs">
                  <button
                    aria-pressed={!single}
                    onClick={() => setView({ ...view, single: false })}
                  >
                    上下滑读
                  </button>
                  <button
                    aria-pressed={!!single}
                    onClick={() => setView({ ...view, single: true })}
                  >
                    左右翻页
                  </button>
                </div>
                <p>
                  {single ? "左右滑动或轻点画面两侧翻页" : "向上滑动连续阅读"}
                  ，轻点画面中央隐藏或显示工具栏。
                </p>
                <div className="ash-toggle">
                  <button
                    aria-pressed={!!view.dim}
                    onClick={() => setView({ ...view, dim: !view.dim })}
                  >
                    夜间调暗 {view.dim ? "开" : "关"}
                  </button>
                  {source}
                </div>
              </>
            )}
            <div className="ash-browse">
              <button
                disabled={!list[index - 1]}
                onClick={() => open(list[index - 1])}
              >
                <ChevronLeftIcon size={19} />
                上一篇
              </button>
              <button
                disabled={!list[index + 1]}
                onClick={() => open(list[index + 1])}
              >
                下一篇
                <ChevronRightIcon size={19} />
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
