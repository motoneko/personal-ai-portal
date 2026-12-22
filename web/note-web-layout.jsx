import React, { useEffect, useRef, useState } from "react";
import DOMPurify from "dompurify";

export function address(raw, base) {
  try {
    const u = new URL(raw, base);
    if (
      ["http:", "https:"].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      u.origin !== location.origin
    )
      return u.href;
  } catch {
    /* A malformed link is plain text. */
  }
  return "";
}

function loader(api, signal, saved) {
  const cache = new Map(),
    queue = [];
  let active = 0,
    bytes = 0;
  function next() {
    if (!queue.length || active >= 4) return;
    const { url, asset, resolve } = queue.shift();
    if (signal.aborted || bytes >= 12 * 1024 * 1024) {
      resolve(null);
      for (const job of queue.splice(0)) job.resolve(null);
      return;
    }
    active++;
    api("web-reader", { method: "POST", signal, body: { url, asset } })
      .then((data) => {
        bytes += data.css?.length || data.data?.length || 0;
        resolve(signal.aborted ? null : data);
      })
      .catch(() => resolve(null))
      .finally(() => {
        active--;
        next();
      });
  }
  return async (raw, base, asset) => {
    if (!raw || signal.aborted) return "";
    if (
      asset === "image" &&
      /^data:image\/(?:png|jpeg|gif|webp|svg\+xml|avif);/i.test(raw)
    )
      return raw;
    const url = address(raw, base);
    if (!url || (base.startsWith("https:") && !url.startsWith("https:")))
      return "";
    const key = asset + " " + url;
    if (saved.has(key)) return saved.get(key);
    if (!cache.has(key)) {
      if (cache.size >= 80) return "";
      cache.set(
        key,
        new Promise((resolve) => {
          queue.push({ url, asset, resolve });
          next();
        }),
      );
    }
    const assetData = await cache.get(key);
    const value =
      asset === "style"
        ? assetData
        : assetData?.data
          ? "data:" + assetData.type + ";base64," + assetData.data
          : "";
    if (value && !signal.aborted) {
      saved.set(key, value);
      let total = 0;
      for (const [key, item] of [...saved].reverse()) {
        total += item.css?.length || item.length;
        if (total > 8 * 1024 * 1024 || saved.size > 96) saved.delete(key);
      }
    }
    return value;
  };
}

// Resolve CSS resources relative to the stylesheet's final URL. CSP also
// blocks any unrecognized URLs, @imports and nested resources.
function styleText(css, base, load) {
  const pending = new Map();
  const urls = /url\((?:"([^"]*)"|'([^']*)'|([^()'"]*))\)/gi;
  // Keep the rule valid before download and if a resource is unavailable.
  // The frame's CSP remains the boundary for all other CSS syntax.
  css = css.replace(/@import\b[^;{}]*;/gi, "");
  function rewrite(values) {
    let left = 6 * 1024 * 1024;
    return css.replace(urls, (match, double, single, bare, index) => {
      const raw = (double ?? single ?? bare).trim();
      if (/^(?:data:|#)/i.test(raw)) return match;
      const font = /\.(?:woff2?|ttf|otf)(?:$|[?#])/i.test(raw);
      if (!values && pending.size < 18 && !pending.has(raw)) {
        // Do not eagerly download an entire multilingual font family.
        const rule = font && css.slice(index, index + 500).split("}")[0];
        const range = rule && rule.match(/unicode-range:\s*([^;}]+)/i)?.[1];
        if (!range || /u\+0{1,4}(?:[-?]|$)/i.test(range))
          pending.set(raw, load(raw, base, font ? "font" : "image"));
      }
      const data = values?.get(raw);
      if (data && data.length <= left) {
        left -= data.length;
        return 'url("' + data + '")';
      }
      return font ? 'local("ReaderFallback")' : "none";
    });
  }
  const plain = rewrite();
  if (!pending.size) return { plain };
  const resolved = Promise.all(
    [...pending].map(async ([key, value]) => [key, await value]),
  ).then((entries) => rewrite(new Map(entries)));
  return { plain, resolved };
}

function prepare(page, base) {
  const fragment = DOMPurify.sanitize(page.html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS:
      "a p div main article section header nav aside footer blockquote pre code kbd samp strong b i em u s small sup sub br hr ul ol li dl dt dd h1 h2 h3 h4 h5 h6 table thead tbody tfoot tr td th caption figcaption details summary mark span button input label figure time wbr del ins bdi abbr address dfn var cite q svg g path rect circle line polyline polygon ellipse img".split(
        " ",
      ),
    ALLOWED_ATTR:
      "href class lang dir title hidden alt width height align colspan rowspan open checked for role type viewBox d x y x1 x2 y1 y2 cx cy rx ry r points transform preserveAspectRatio fill fill-rule clip-rule stroke stroke-width stroke-linecap stroke-linejoin opacity fill-opacity".split(
        " ",
      ),
  });
  const links = [];
  for (const a of fragment.querySelectorAll("a[href]")) {
    const dest = address(a.getAttribute("href"), base);
    a.removeAttribute("href");
    if (dest) {
      a.dataset.link = String(links.push(dest) - 1);
      a.setAttribute("href", "#");
      a.title ||= dest;
    }
  }
  for (const node of fragment.querySelectorAll("input")) {
    if (!["checkbox", "radio"].includes(node.type)) node.remove();
  }
  const box = document.createElement("div");
  box.appendChild(fragment);
  return { html: box.innerHTML, links };
}

// The opaque iframe receives only this document and its inert resources.
// Only indices into the current page are accepted for image and link requests.
export default function WebLayout({ page, api, handlers, position, saved }) {
  const frame = useRef(null),
    callbacks = useRef(handlers);
  callbacks.current = handlers;
  const [ready, setReady] = useState(false),
    [visible, setVisible] = useState(false);
  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => callbacks.current.fallback(), 16000);
    return () => clearTimeout(timer);
  }, [visible]);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController(),
      { signal } = controller;
    const load = loader(api, signal, saved);
    const base = address(page.layout.base || page.url, page.url) || page.url;
    const { port1: port, port2 } = new MessageChannel();
    let links = [];
    async function render() {
      const { root, body } = page.layout;
      const styles = await Promise.all(
        (page.layout.styles || []).map(async (s) => {
          const resource = s.url
            ? await load(s.url, base, "style")
            : { css: s.css, url: base };
          if (!resource?.css || signal.aborted) return null;
          return { ...resource, media: s.media };
        }),
      );
      if (signal.aborted) return;
      if (styles.length && !styles.some(Boolean))
        throw Error("无法加载网页样式");
      const fragment = prepare(page, base);
      links = fragment.links;
      const sheets = styles
        .filter(Boolean)
        .map(({ url, css, media }, index) => {
          const { plain, resolved } = styleText(css, url, load);
          resolved?.then((text) => {
            if (!signal.aborted)
              port.postMessage({ type: "style", index, css: text });
          });
          return { css: plain, media };
        });
      port.postMessage({
        type: "page",
        attrs: { root, body },
        html: fragment.html,
        sheets,
        position,
        hash: new URL(page.url).hash.slice(1),
      });
    }
    port.onmessage = ({ data }) => {
      if (signal.aborted) return;
      const cb = callbacks.current;
      switch (data.type) {
        case "connected":
          render().catch(() => {
            if (!signal.aborted) cb.fallback();
          });
          break;
        case "ready":
          setVisible(true);
          break;
        case "failed":
          cb.fallback();
          break;
        case "image": {
          const raw = page.layout.images?.[data.index];
          if (raw)
            load(raw, base, "image").then((src) => {
              if (src && !signal.aborted)
                port.postMessage({ type: "image", index: data.index, src });
            });
          break;
        }
        case "link": {
          const dest = links[data.index];
          if (!dest) break;
          const target = new URL(dest);
          if (target.hash && dest.split("#")[0] === page.url.split("#")[0]) {
            port.postMessage({ type: "jump", hash: target.hash.slice(1) });
          } else cb.navigate(dest);
          break;
        }
        case "menu": {
          const bounds = frame.current.getBoundingClientRect();
          cb.menu(data.text, bounds.left + data.x, bounds.top + data.y);
          break;
        }
        case "selection":
          cb.selection(data.text, data.dragging);
          break;
        case "scroll":
          cb.scroll(data.value);
          break;
        case "clear":
          cb.clear();
          break;
        case "escape":
          cb.escape();
          break;
        case "interactive":
          cb.interactive();
          break;
      }
    };
    frame.current.contentWindow.postMessage("reader", "*", [port2]);
    return () => {
      controller.abort();
      port.close();
    };
  }, [ready, page, api, saved]);
  return (
    <div className="web-layout">
      {!visible && <p role="status">正在还原网页布局…</p>}
      <iframe
        ref={frame}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title="网页预览"
        src="/portal-api/web-reader/frame"
        onLoad={() => setReady(true)}
        style={{ visibility: visible ? "visible" : "hidden" }}
      />
    </div>
  );
}
