// Runs in an opaque origin. The portal supplies inert markup, CSS and image
// data. There are no credentials, notes or translation API calls in this frame.
(() => {
  window.addEventListener("message", function start(event) {
    if (event.source !== parent || parent === window || !event.ports[0]) return;
    window.removeEventListener("message", start);
    const port = event.ports[0];
    const send = (type, detail = {}) => port.postMessage({ type, ...detail });
    const root = document.documentElement;
    const styles = [];
    const images = new Map();
    function addStyle(css, media) {
      const style = document.createElement("style");
      if (media) style.media = media;
      style.textContent = css;
      document.head.appendChild(style);
      return style;
    }
    function populate({ html, attrs, sheets, hash, position }) {
      for (const [node, values] of [
        [root, attrs.root],
        [document.body, attrs.body],
      ]) {
        for (const [name, value] of Object.entries(values || {})) {
          if (/^(class|dir|lang|data-[a-z0-9-]+)$/.test(name))
            node.setAttribute(name, value);
        }
      }
      for (const sheet of sheets) styles.push(addStyle(sheet.css, sheet.media));
      addStyle(`html{overscroll-behavior:contain;scroll-padding-top:5rem}
        body{overflow-wrap:break-word}img{max-width:100%}pre{overflow:auto}
        main,article,p,h1,h2,h3,pre,code{-webkit-user-select:text;user-select:text}
        [data-md-component="search"],label[for="__search"]{display:none!important}
        .md-sidebar__scrollwrap{max-height:calc(100vh - 110px)}
        button[aria-label="Toggle theme"] div:empty:before{content:"☾";font-size:21px;line-height:1}
        .dark button[aria-label="Toggle theme"] div:empty:before{content:"☀"}
        .md-typeset .tabbed-labels>label{cursor:pointer}
        .md-typeset .tabbed-labels>label[data-reader-active]{border-bottom:2px solid currentColor;color:var(--md-accent-fg-color)}`);
      // The parent sanitizes the allowlisted fragment with DOMPurify. No
      // source style text or resource URL is ever parsed as part of the HTML.
      document.body.innerHTML = html;
      for (const el of document.querySelectorAll("[data-anchor]"))
        el.id = el.dataset.anchor;
      for (const el of document.querySelectorAll("[data-inline]"))
        el.style.cssText = el.dataset.inline;
      for (const el of document.querySelectorAll("input[data-group]"))
        el.name = el.dataset.group;
      const observer = new IntersectionObserver(
        (entries) => {
          for (const { target, isIntersecting } of entries)
            if (isIntersecting) {
              observer.unobserve(target);
              send("image", { index: Number(target.dataset.image) });
            }
        },
        { rootMargin: "500px" },
      );
      for (const image of document.querySelectorAll("img[data-image]")) {
        images.set(Number(image.dataset.image), image);
        observer.observe(image);
      }
      // Material documentation sites declare their light/dark palettes on
      // radio buttons. Apply the matching values without executing site JS.
      const palette = [
        ...document.querySelectorAll("input[data-md-color-media]"),
      ]
        .reverse()
        .find((el) => matchMedia(el.dataset.mdColorMedia).matches);
      if (palette) {
        for (const key of [
          "mdColorScheme",
          "mdColorPrimary",
          "mdColorAccent",
        ]) {
          if (palette.dataset[key])
            document.body.dataset[key] = palette.dataset[key];
        }
      }
      updateTabs();
      if (position != null || !jump(hash))
        scrollTo({ top: position || 0, behavior: "instant" });
      send("ready");
    }
    function jump(hash) {
      if (!hash) return false;
      try {
        const target = document.getElementById(decodeURIComponent(hash));
        if (!target) return false;
        target.scrollIntoView({ block: "start", behavior: "instant" });
        return true;
      } catch {
        return false;
      }
    }
    function updateTabs() {
      for (const label of document.querySelectorAll(
        ".tabbed-labels label[for]",
      )) {
        label.toggleAttribute("data-reader-active", !!label.control?.checked);
      }
    }
    function toggleDrawer(open) {
      const drawer = document
        .querySelector('button[aria-label="Close menu"]')
        ?.closest(".fixed");
      if (!drawer) return;
      drawer.classList.toggle("translate-x-full", !open);
      const backdrop = drawer.previousElementSibling;
      if (backdrop?.classList.contains("fixed")) {
        backdrop.classList.toggle("pointer-events-none", !open);
        backdrop.classList.toggle("opacity-0", !open);
        backdrop.onclick = () => toggleDrawer(false);
      }
    }
    function follow(e) {
      const a = e.target.closest("a");
      if (a) {
        e.preventDefault();
        if (a.hasAttribute("data-link"))
          send("link", { index: Number(a.dataset.link) });
        return;
      }
      const button = e.target.closest("button");
      if (!button) return;
      const action = button.getAttribute("aria-label");
      if (action === "Toggle theme") root.classList.toggle("dark");
      else if (action === "Open menu" || action === "Close menu")
        toggleDrawer(action === "Open menu");
      else {
        const label = button.textContent.trim().toLowerCase();
        const anchor = {
          "get started": "quick-start",
          community: "community",
          "news 🔥": "news",
        }[label];
        if (typeof anchor === "string" && document.getElementById(anchor)) {
          toggleDrawer(false);
          jump(anchor);
        } else send("interactive");
      }
    }
    function selection() {
      return window.getSelection()?.toString().trim() || "";
    }
    let dragging = false;
    const reportSelection = () =>
      send("selection", { text: selection(), dragging });
    function finishSelection() {
      if (!dragging) return;
      dragging = false;
      reportSelection();
    }
    document.addEventListener("selectionchange", reportSelection);
    window.addEventListener("pointerup", finishSelection);
    window.addEventListener("pointercancel", finishSelection);
    window.addEventListener("blur", finishSelection);
    document.addEventListener("contextmenu", (e) => {
      const text = selection();
      if (!text) return;
      e.preventDefault();
      send("menu", { text, x: e.clientX, y: e.clientY });
    });
    document.addEventListener("scroll", () =>
      send("scroll", { value: scrollY }),
    );
    document.addEventListener("pointerdown", (e) => {
      send("clear");
      if (e.isPrimary && e.button === 0) {
        dragging = true;
        reportSelection();
      }
    });
    document.addEventListener("click", follow);
    document.addEventListener("change", updateTabs);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        send("escape");
      }
    });
    port.onmessage = ({ data }) => {
      switch (data.type) {
        case "page":
          try {
            populate(data);
          } catch {
            send("failed");
          }
          break;
        case "style":
          styles[data.index].textContent = data.css;
          break;
        case "image":
          if (images.has(data.index)) images.get(data.index).src = data.src;
          break;
        case "jump":
          jump(data.hash);
          break;
      }
    };
    send("connected");
  });
})();
