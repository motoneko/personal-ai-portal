import React, {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import DOMPurify from "dompurify";
import { Button, Tag } from "animal-island-ui";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CloseIcon,
  ExpandIcon,
  ExternalLinkIcon,
  GlobeIcon,
  GripIcon,
  SidebarIcon,
  RefreshIcon,
} from "naive-icons";
import { languages, translateText } from "./translator.jsx";
import useWebWindow from "./note-web-window.jsx";
import NoteWindow from "./note-chat-window.jsx";
import WebLayout, { address } from "./note-web-layout.jsx";

function formatPage(page) {
  const doc = DOMPurify.sanitize(page.html, {
    RETURN_DOM: true,
    ALLOWED_TAGS:
      "a p div main article section header nav aside footer blockquote pre code kbd samp strong b i em u s small sup sub br hr ul ol li dl dt dd h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr td th caption figcaption details summary mark span".split(
        " ",
      ),
    ALLOWED_ATTR: ["data-anchor", "href"],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  const base = address(page.layout?.base || page.url, page.url) || page.url;
  for (const link of doc.querySelectorAll("a[href]")) {
    const url = address(link.getAttribute("href"), base);
    if (link.textContent.trim() === "¶") {
      link.remove();
      continue;
    }
    if (!url) link.removeAttribute("href");
    else {
      link.href = url;
      link.rel = "noreferrer noopener";
      link.target = "_blank";
    }
  }
  const body = doc.querySelector("main") || doc;
  if (body.querySelector("article")) {
    for (const el of body.querySelectorAll("nav, aside:not(article aside)"))
      el.remove();
  }
  if (!body.textContent.trim())
    throw Error("此页没有可直接阅读的正文，请打开原网页。");
  return body.innerHTML;
}

function selected(root) {
  const selection = window.getSelection();
  if (
    !selection?.isCollapsed &&
    root?.contains(selection?.anchorNode) &&
    root.contains(selection.focusNode)
  )
    return selection.toString().trim();
  return "";
}

function Tool({ label, icon: Icon, ...options }) {
  return (
    <button
      type="button"
      className="note-chat-icon"
      title={label}
      aria-label={label}
      {...options}
    >
      <Icon size={21} />
    </button>
  );
}

const Content = React.memo(function Content({ html }) {
  return (
    <div
      className="web-reader-text"
      dir="auto"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
});

export default function NoteWebReader({ initial, api, close, onReflow }) {
  const dialog = useRef(null),
    workspace = useRef(null),
    body = useRef(null),
    input = useRef(null);
  const [history, setHistory] = useState({ entries: [initial], index: 0 });
  const url = history.entries[history.index];
  const saved = useRef(new Map());
  const [interactive, setInteractive] = useState(false);
  const scrollOffsets = useRef(new Map());
  const [draft, setDraft] = useState(initial);
  const [page, setPage] = useState(null),
    [error, setError] = useState("");
  const [simple, setSimple] = useState(false);
  const [failed, setFailed] = useState(false);
  const styled = page?.layout && !simple && !failed;
  const win = useWebWindow(dialog, onReflow);
  const lastInitial = useRef(initial);
  const externalLink = useEffectEvent(() => {
    if (initial) navigate(initial);
    else input.current?.focus({ preventScroll: true });
  });
  useEffect(() => {
    if (lastInitial.current === initial) return;
    lastInitial.current = initial;
    externalLink();
  }, [initial]);
  const [menu, setMenu] = useState(null);
  const [selection, setSelection] = useState("");
  const [target, setTarget] = useState("auto");
  const [translation, setTranslation] = useState(null);
  const [translationPanel, setTranslationPanel] = useState("");
  const request = useRef(null);
  const automatic = Boolean(translation && translationPanel !== "collapsed");
  const pending = useRef(null);

  // Only a new selection from the page can start a translation. Reopening a
  // collapsed window or changing the layout must not submit a stale selection.
  function selectText(text, dragging = false) {
    clearTimeout(pending.current);
    setSelection(text);
    if (automatic && !dragging && text && text !== translation.text) {
      pending.current = setTimeout(() => translate(text, target, true), 350);
    }
  }
  const readSelection = useEffectEvent((dragging) => {
    if (body.current) selectText(selected(body.current), dragging);
  });
  useLayoutEffect(() => {
    if (translation?.text) {
      const panel = workspace.current.querySelector("#note-translation-panel");
      if (panel) panel.scrollTop = 0;
    }
  }, [translation?.text, target]);
  const displayed = page?.url || url;
  useLayoutEffect(() => {
    if (!lastInitial.current) input.current.focus({ preventScroll: true });
    let dragging = false;
    const update = () => readSelection(dragging);
    const start = (e) => {
      if (e.isPrimary && e.button === 0 && body.current?.contains(e.target)) {
        dragging = true;
        clearTimeout(pending.current);
      }
    };
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      update();
    };
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    document.addEventListener("selectionchange", update, options);
    document.addEventListener("pointerdown", start, options);
    window.addEventListener("pointerup", finish, options);
    window.addEventListener("pointercancel", finish, options);
    window.addEventListener("blur", finish, options);
    return () => {
      events.abort();
      clearTimeout(pending.current);
      request.current?.abort();
    };
  }, []);

  function dismissTranslation() {
    clearTimeout(pending.current);
    request.current?.abort();
    setTranslation(null);
    setTranslationPanel("");
  }
  useEffect(() => {
    const controller = new AbortController();
    input.current.setCustomValidity("");
    setDraft(url);
    setPage(null);
    setError("");
    setInteractive(false);
    setFailed(false);
    selectText("");
    setMenu(null);
    dismissTranslation();
    if (!url) return;
    api("web-reader", {
      method: "POST",
      signal: controller.signal,
      body: { url },
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const finalURL = address(data.url);
        if (!finalURL) throw Error("无法打开该地址。");
        setPage({ ...data, url: finalURL, text: formatPage(data) });
        setDraft(finalURL);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [api, history]);

  useLayoutEffect(() => {
    if (!page || styled) return;
    if (scrollOffsets.current.has(page.url)) {
      body.current.scrollTop = scrollOffsets.current.get(page.url);
      return;
    }
    body.current.scrollTop = 0;
    try {
      const hash = decodeURIComponent(new URL(page.url).hash.slice(1));
      if (hash)
        [...body.current.querySelectorAll("[data-anchor]")]
          .find((el) => el.dataset.anchor === hash)
          ?.scrollIntoView({ block: "start", behavior: "instant" });
    } catch {
      /* Keep malformed anchors at the start. */
    }
  }, [page, styled]);

  function navigate(raw) {
    const value = raw.trim();
    const next = address(
      /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : "https://" + value,
    );
    if (!next) {
      input.current.setCustomValidity("请输入有效的外部 HTTP 或 HTTPS 网址");
      input.current.reportValidity();
      return;
    }
    clearTimeout(pending.current);
    const entries = [...history.entries.slice(0, history.index + 1), next]
      .filter(Boolean)
      .slice(-50);
    setHistory({ entries, index: entries.length - 1 });
  }
  async function translate(text, language = target, fromSelection = false) {
    clearTimeout(pending.current);
    if (!text) return;
    setTranslationPanel("");
    if (!fromSelection) setMenu(null);
    if (text === translation?.text && language === target && !translation.error)
      return;
    request.current?.abort();
    if (new TextEncoder().encode(text).length > 100000) {
      setTranslation({ text, error: "选区超过翻译上限，请缩小范围。" });
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setTranslation({ text, busy: true });
    try {
      const result = await translateText(
        api,
        text,
        language,
        controller.signal,
      );
      if (!controller.signal.aborted)
        setTranslation({ text, result: result.text });
    } catch (e) {
      if (!controller.signal.aborted)
        setTranslation({ text, error: e.message });
    }
  }
  function contextMenu(e) {
    const text = selected(body.current);
    if (!text) return;
    e.preventDefault();
    showMenu(text, e.clientX, e.clientY);
  }
  function showMenu(text, x, y) {
    const bounds = dialog.current.getBoundingClientRect();
    setMenu({
      text,
      x: Math.max(bounds.left + 8, Math.min(x, bounds.right - 170)),
      y: Math.max(bounds.top + 8, Math.min(y, bounds.bottom - 108)),
    });
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      setMenu(null);
      setTranslation((prev) =>
        prev && prev.result === text ? { ...prev, copied: true } : prev,
      );
    } catch {
      setMenu(null);
      setTranslation((prev) => ({
        ...prev,
        text: prev?.text || text,
        error: "复制失败，请手动选择文字复制。",
      }));
    }
  }
  function dismiss() {
    if (win.split) onReflow();
    close();
  }
  const keydown = useEffectEvent((e) => {
    if (e.key === "Escape" && !e.defaultPrevented) {
      e.preventDefault();
      escape();
    }
  });
  useEffect(() => {
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, []);
  function escape() {
    if (menu) setMenu(null);
    else if (translationPanel === "layout") setTranslationPanel("");
    else if (translation) dismissTranslation();
    else dismiss();
  }
  function rememberScroll(value, key) {
    setMenu(null);
    if (!page) return;
    const offsets = scrollOffsets.current;
    offsets.set(key, value);
    if (offsets.size > 50) offsets.delete(offsets.keys().next().value);
  }
  return createPortal(
    <dialog
      className="note-web-reader"
      aria-label="网页浏览器"
      ref={dialog}
      open
      {...win.props}
      onPointerDown={(e) => {
        if (!e.target.closest(".web-reader-menu")) setMenu(null);
      }}
      onClick={(e) => {
        e.stopPropagation();
      }}
    >
      <div className="web-reader-bar" {...win.title}>
        <Tool
          label="后退"
          icon={ArrowLeftIcon}
          disabled={!history.index}
          onClick={() => setHistory({ ...history, index: history.index - 1 })}
        />
        <Tool
          label="前进"
          icon={ArrowRightIcon}
          disabled={history.index + 1 >= history.entries.length}
          onClick={() => setHistory({ ...history, index: history.index + 1 })}
        />
        <Tool
          label="刷新网页"
          icon={RefreshIcon}
          disabled={!url}
          onClick={() => {
            saved.current.clear();
            setHistory({ ...history });
          }}
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(draft);
          }}
        >
          <GlobeIcon size={20} />
          <input
            ref={input}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            aria-label="网页地址"
            placeholder="输入或粘贴网页地址"
            value={draft}
            onChange={(e) => {
              e.currentTarget.setCustomValidity("");
              setDraft(e.target.value);
            }}
          />
          <Button htmlType="submit" size="small" disabled={!draft.trim()}>
            前往
          </Button>
        </form>
        {displayed && (
          <a
            href={displayed}
            className="note-chat-icon"
            target="_blank"
            rel="noopener noreferrer"
            title="打开原网页"
            aria-label="打开原网页"
          >
            <ExternalLinkIcon size={21} />
          </a>
        )}
        {win.canSplit && (
          <button
            type="button"
            className="web-compare-button"
            aria-label={win.split ? "恢复悬浮" : "并排阅读"}
            aria-pressed={win.split}
            onClick={win.toggleSplit}
          >
            <SidebarIcon size={18} />
            <span>{win.split ? "恢复悬浮" : "并排阅读"}</span>
          </button>
        )}
        <Tool
          label={win.full ? "还原窗口" : "全屏浏览"}
          icon={ExpandIcon}
          onClick={win.toggleFull}
        />
        <Tool label="关闭网页" icon={CloseIcon} onClick={dismiss} />
      </div>
      <div className="web-reader-info" {...win.title}>
        {page?.layout ? (
          <div className="web-reader-view" role="group" aria-label="显示方式">
            <button
              type="button"
              aria-pressed={!!styled}
              onClick={() => {
                setSimple(false);
                setFailed(false);
                selectText("");
              }}
            >
              网页
            </button>
            <button
              type="button"
              aria-pressed={!styled}
              onClick={() => {
                setSimple(true);
                selectText("");
              }}
            >
              阅读
            </button>
          </div>
        ) : (
          <Tag color="app-green">只读浏览</Tag>
        )}
        <strong
          className="web-window-grip"
          tabIndex={win.full ? undefined : 0}
          onKeyDown={win.keys}
          title={
            win.full ? page?.title : "拖动或用方向键移动窗口，拖动边缘调整大小"
          }
        >
          {!win.full && <GripIcon size={18} />}
          <span>{page?.title || "网页阅读"}</span>
        </strong>
        <Button
          size="small"
          disabled={!selection}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => translate(selection)}
        >
          翻译选区
        </Button>
      </div>
      <div className="web-reader-body" ref={workspace}>
        {styled ? (
          <WebLayout
            page={page}
            saved={saved.current}
            api={api}
            position={scrollOffsets.current.get("layout:" + page.url)}
            handlers={{
              navigate,
              escape,
              selection: selectText,
              menu: showMenu,
              interactive: () => setInteractive(true),
              clear: () => {
                setMenu(null);
                setInteractive(false);
              },
              fallback: () => {
                selectText("");
                setFailed(true);
              },
              scroll: (value) => rememberScroll(value, "layout:" + page.url),
            }}
          />
        ) : (
          <div
            className="web-reader-scroll"
            ref={body}
            onScroll={(e) =>
              rememberScroll(e.currentTarget.scrollTop, page?.url)
            }
            onContextMenu={contextMenu}
            onClick={(e) => {
              const link = e.target.closest(".web-reader-text a[href]");
              if (!link || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
                return;
              e.preventDefault();
              navigate(link.href);
            }}
          >
            {!url || error ? (
              <div className="web-reader-placeholder">
                <GlobeIcon size={48} />
                <h3>{error ? "暂时无法预览" : "在笔记旁阅读网页"}</h3>
                {error && <p role="alert">{error}</p>}
                <p>
                  支持公开网页和纯文本。需要登录、运行脚本或浏览 PDF
                  时，请打开原网页。
                </p>
                {url && (
                  <a target="_blank" rel="noopener noreferrer" href={url}>
                    在新标签页打开
                  </a>
                )}
              </div>
            ) : !page ? (
              <p role="status">正在读取网页…</p>
            ) : (
              <Content html={page.text} />
            )}
          </div>
        )}
        {translation && (
          <NoteWindow
            container={workspace}
            open={translationPanel !== "collapsed"}
            setOpen={(open) => {
              clearTimeout(pending.current);
              setTranslationPanel(open ? "" : "collapsed");
            }}
            panel={translationPanel}
            setPanel={setTranslationPanel}
            onClose={dismissTranslation}
          >
            <select
              aria-label="翻译目标语言"
              value={target}
              onChange={(e) => {
                const language = e.target.value;
                setTarget(language);
                translate(translation.text, language);
              }}
            >
              {languages.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
            <blockquote key={translation.text} dir="auto">
              {translation.text}
            </blockquote>
            {translation.busy && <p role="status">正在翻译…</p>}
            {translation.error && <p role="alert">{translation.error}</p>}
            {translation.result && (
              <>
                <div className="web-reader-result" dir="auto">
                  {translation.result}
                </div>
                <Button size="small" onClick={() => copy(translation.result)}>
                  {translation.copied ? "已复制" : "复制译文"}
                </Button>
              </>
            )}
            {translation.error && (
              <Button size="small" onClick={() => translate(translation.text)}>
                重新翻译
              </Button>
            )}
          </NoteWindow>
        )}
      </div>
      {page && (
        <div className="web-reader-help">
          {interactive ? (
            <a target="_blank" href={displayed} rel="noopener noreferrer">
              这个按钮需要原站脚本，点击打开原网页
            </a>
          ) : automatic ? (
            "划词自动翻译已开启。收起或关闭译文后，改为手动翻译。"
          ) : failed ? (
            "原站样式加载失败，已切换到阅读视图。点击「网页」重试。"
          ) : (
            "选中文字后右键翻译，或点「翻译选区」。需要运行脚本时请打开原网页。"
          )}
        </div>
      )}
      {menu && (
        <div
          className="web-reader-menu"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <Button
            size="small"
            type="primary"
            onClick={() => translate(menu.text)}
          >
            AI 翻译
          </Button>
          <Button size="small" type="text" onClick={() => copy(menu.text)}>
            复制原文
          </Button>
        </div>
      )}
      {win.handles}
    </dialog>,
    document.body,
  );
}
