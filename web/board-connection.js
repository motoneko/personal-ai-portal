const signature = (e) => `${e.version}:${e.versionNonce}`;
const newer = (a, b) =>
  a.version > b.version ||
  (a.version === b.version && a.versionNonce < b.versionNonce);
export class BoardConnection {
  constructor({
    api,
    reconcileElements,
    captureUpdate,
    request,
    base,
    id,
    name,
    onStatus,
    onFatal,
  }) {
    Object.assign(this, {
      api,
      reconcileElements,
      captureUpdate,
      request,
      base,
      id,
      name,
      onStatus,
      onFatal,
    });
    this.pending = new Map();
    this.observed = new Map();
    this.uploaded = new Set();
    this.loadingFiles = new Set();
    this.ready = false;
    this.closed = false;
    this.readOnly = false;
    this.attempt = 0;
    this.offline = () => {
      this.ready = false;
      this.inflight = null;
      this.cancelSend();
      clearTimeout(this.reconnect);
      const old = this.ws;
      this.ws = null;
      old?.close();
      this.report(
        this.pending.size
          ? "离线 · 修改暂存在当前页面，请勿关闭"
          : "离线 · 等待恢复网络",
      );
    };
    this.online = () => {
      if (!this.closed) {
        clearTimeout(this.reconnect);
        this.connect();
      }
    };
    window.addEventListener("offline", this.offline);
    window.addEventListener("online", this.online);
    this.connect();
  }
  report(message) {
    if (!this.closed) this.onStatus(message, this.pending.size > 0);
  }
  connect() {
    if (this.closed) return;
    if (!navigator.onLine) {
      this.offline();
      return;
    }
    const previous = this.ws;
    this.ready = false;
    this.inflight = null;
    this.cancelSend();
    this.ws = null;
    previous?.close();
    const url = new URL(`${this.base}/boards/${this.id}/socket`, location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.report(
      this.pending.size
        ? "重新连接中 · 修改暂存在当前页面"
        : "正在连接协作画布…",
    );
    const ws = (this.ws = new WebSocket(url));
    ws.onmessage = (event) => {
      if (this.closed || ws !== this.ws) return;
      try {
        this.message(JSON.parse(event.data));
      } catch {
        this.blocked = true;
        this.report("收到无效画布数据，请导出备份后重新打开。");
      }
    };
    ws.onclose = async () => {
      if (this.closed || ws !== this.ws) return;
      this.ready = false;
      this.inflight = null;
      this.cancelSend();
      this.report(
        this.pending.size
          ? "离线 · 修改暂存在当前页面，请勿关闭"
          : "连接中断，正在自动重连…",
      );
      try {
        await this.request("session");
        await this.request(`boards/${this.id}`);
      } catch (e) {
        if (e.status === 401 || e.status === 403 || e.status === 404) {
          this.fatal("分享或登录已失效，请重新打开有效链接。");
          return;
        }
      }
      if (!this.closed && ws === this.ws)
        this.reconnect = setTimeout(
          () => this.connect(),
          Math.min(10000, 700 * 2 ** this.attempt++),
        );
    };
  }
  fatal(message) {
    this.dispose();
    this.onFatal(message);
  }
  message(m) {
    if (m.type === "snapshot") {
      this.clientId = m.clientId;
      this.readOnly = m.readOnly;
      this.attempt = 0;
      this.ready = true;
      this.initialized = true;
      this.blocked = false;
      this.inflight = null;
      this.apply(m.elements, true);
      this.report(
        this.readOnly
          ? "只读 · 实时同步中"
          : this.pending.size
            ? "正在同步…"
            : "已同步 · 可一起绘画",
      );
      this.presence(null, "up");
      this.scheduleSend();
    } else if (m.type === "patch") {
      this.apply(m.elements);
      this.scheduleSend();
    } else if (m.type === "ack") {
      if (this.inflight?.id === m.id) {
        this.inflight = null;
        this.apply(m.elements);
        this.report(this.pending.size ? "正在同步…" : "已保存 · 实时协作中");
        this.scheduleSend();
      }
    } else if (m.type === "presence") {
      const collaborators = new Map(
        (m.peers || [])
          .filter((p) => p.id !== this.clientId)
          .map((p) => [
            p.id,
            {
              username: p.name,
              pointer: p.pointer,
              button: p.button,
              selectedElementIds: p.selectedElementIds || {},
              isCurrentUser: false,
            },
          ]),
      );
      this.api.updateScene({
        collaborators,
        captureUpdate: this.captureUpdate,
      });
      this.onStatus(null, this.pending.size > 0, m.peers || []);
    } else if (m.type === "error") {
      if (m.id) this.blocked = true;
      this.inflight = null;
      this.report(m.error || "同步失败，请重试或导出备份。");
    }
  }
  apply(remote, replace = false) {
    if (!Array.isArray(remote)) throw Error("Invalid elements");
    const scene = this.api.getSceneElementsIncludingDeleted();
    // Excalidraw mutates elements before React calls onChange. Capture those
    // edits before a remote patch/ACK advances observed signatures; otherwise
    // a just-drawn point (including the final one) can be silently swallowed.
    this.change(scene);
    for (const e of remote) {
      const p = this.pending.get(e.id);
      if (p && !newer(p, e)) this.pending.delete(e.id);
    }
    const local = replace ? remote : scene;
    const incoming = replace ? [...this.pending.values()] : remote;
    const merged = this.reconcileElements(
      local,
      incoming,
      this.api.getAppState(),
    );
    for (const e of merged) this.observed.set(e.id, signature(e));
    this.api.updateScene({
      elements: merged,
      captureUpdate: this.captureUpdate,
    });
    this.loadFiles(merged);
  }
  async loadFiles(elements) {
    for (const e of elements) {
      if (
        e.type !== "image" ||
        !e.fileId ||
        e.isDeleted ||
        this.api.getFiles()[e.fileId] ||
        this.loadingFiles.has(e.fileId)
      )
        continue;
      const id = e.fileId;
      this.loadingFiles.add(id);
      try {
        const f = await this.request(
          `boards/${this.id}/files/${encodeURIComponent(id)}`,
        );
        if (!this.closed) {
          this.uploaded.add(id);
          this.api.addFiles([f]);
        }
      } catch (err) {
        if (!this.closed) this.report("部分图片尚未加载，点击重新同步可重试。");
      } finally {
        this.loadingFiles.delete(id);
      }
    }
  }
  change(elements) {
    if (this.closed || !this.initialized || this.readOnly) return;
    let changed = false;
    for (const e of elements) {
      if (this.observed.get(e.id) !== signature(e)) {
        this.observed.set(e.id, signature(e));
        this.pending.set(e.id, structuredClone(e));
        changed = true;
      }
    }
    if (changed) {
      this.blocked = false;
      this.report(
        this.ready ? "正在同步…" : "离线 · 修改暂存在当前页面，请勿关闭",
      );
      this.scheduleSend();
    }
  }
  cancelSend() {
    clearTimeout(this.timer);
    this.timer = null;
  }
  scheduleSend() {
    if (
      this.timer != null ||
      this.closed ||
      !this.ready ||
      this.blocked ||
      this.inflight ||
      this.flushing ||
      !this.pending.size ||
      this.readOnly
    )
      return;
    // Continuous pointer moves must not postpone an already scheduled send.
    // Apply the same 20 Hz limit to ACK-driven sends; keep one batch in flight.
    const delay = Math.max(
      0,
      50 - (performance.now() - (this.lastSent ?? -Infinity)),
    );
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, delay);
  }
  async flush() {
    if (
      this.closed ||
      !this.ready ||
      this.blocked ||
      this.inflight ||
      this.flushing ||
      !this.pending.size ||
      this.readOnly
    )
      return;
    const socket = this.ws;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    this.flushing = true;
    try {
      const elements = [];
      let bytes = 0;
      for (const e of this.pending.values()) {
        const size = new TextEncoder().encode(JSON.stringify(e)).length;
        if (size > 512 * 1024)
          throw Error("单个图形过大，请导出备份并减少笔迹点数。");
        if (
          elements.length &&
          (elements.length >= 200 || bytes + size > 800 * 1024)
        )
          break;
        if (
          e.type === "image" &&
          e.fileId &&
          !e.isDeleted &&
          !this.uploaded.has(e.fileId)
        ) {
          const file = this.api.getFiles()[e.fileId];
          if (!file) throw Error("图片尚未准备好，请稍后点击重新同步。");
          await this.request(
            `boards/${this.id}/files/${encodeURIComponent(e.fileId)}`,
            { method: "PUT", body: JSON.stringify(file) },
          );
          this.uploaded.add(e.fileId);
        }
        elements.push(e);
        bytes += size;
      }
      if (
        !this.ready ||
        this.closed ||
        this.ws !== socket ||
        socket.readyState !== WebSocket.OPEN
      )
        return;
      const id = crypto.randomUUID();
      this.inflight = { id };
      socket.send(JSON.stringify({ type: "patch", id, elements }));
      this.lastSent = performance.now();
    } catch (e) {
      if (!this.closed && this.ws === socket && this.ready) {
        this.inflight = null;
        this.blocked = true;
        this.report(e.message || "保存失败，请重试或导出备份。");
      }
    } finally {
      this.flushing = false;
      // A reconnect may finish while an image upload from the old socket awaits.
      this.scheduleSend();
    }
  }
  presence(pointer, button = "up", selection = {}) {
    if (!this.ready || this.closed || this.ws.readyState !== WebSocket.OPEN)
      return;
    const now = performance.now();
    if (
      pointer &&
      button === this.lastButton &&
      now - (this.lastPresence || 0) < 50
    )
      return;
    this.lastButton = button;
    this.lastPresence = now;
    this.ws.send(
      JSON.stringify({
        type: "presence",
        name: this.name,
        pointer,
        button,
        selectedElementIds: Object.fromEntries(
          Object.entries(selection)
            .filter(([, selected]) => selected)
            .slice(0, 100),
        ),
      }),
    );
  }
  retry() {
    this.blocked = false;
    this.loadFiles(this.api.getSceneElementsIncludingDeleted());
    this.scheduleSend();
    if (!this.pending.size && this.ready)
      this.report(this.readOnly ? "只读 · 实时同步中" : "已同步 · 可一起绘画");
  }
  dispose() {
    this.closed = true;
    window.removeEventListener("offline", this.offline);
    window.removeEventListener("online", this.online);
    this.cancelSend();
    clearTimeout(this.reconnect);
    this.ws?.close();
    this.pending.clear();
  }
}
