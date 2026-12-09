// Keep terminal traffic out of React state. Input acknowledgements can be in
// flight together; uncertain input is never replayed after a disconnect.
export function createClaudeTransport({
  url,
  output,
  connected,
  error,
  expired,
  check,
  Socket = WebSocket,
}) {
  let socket,
    disposed = false,
    ended = false,
    uncertain = false,
    cursor = -1;
  let batch = [],
    batchScheduled = false,
    retryTimer,
    heartbeat,
    attempts = 0,
    lastMessage = 0;
  let outputQueue = Promise.resolve();
  const pending = new Map();
  const transmit = (m) => {
    if (socket?.readyState !== 1 || socket.bufferedAmount > 131072)
      return false;
    try {
      const raw = JSON.stringify(m);
      if (new TextEncoder().encode(raw).length > 65536) return false;
      socket.send(raw);
      return true;
    } catch {
      return false;
    }
  };
  const failPending = () => {
    const count = batch.length + pending.size;
    batchScheduled = false;
    for (const part of batch) part.resolve(false);
    batch = [];
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.resolve(false);
    }
    pending.clear();
    if (count) {
      uncertain = true;
      error("输入未确认，请重新连接后查看终端，避免重复发送。");
    }
  };
  const flush = () => {
    batchScheduled = false;
    if (!batch.length) return;
    if (pending.size >= 32) {
      failPending();
      socket?.close();
      return;
    }
    const parts = batch;
    batch = [];
    const id = crypto.randomUUID(),
      resolve = (ok) => parts.forEach((p) => p.resolve(ok));
    const item = {
      resolve,
      timer: setTimeout(() => {
        failPending();
        socket?.close();
      }, 15000),
    };
    pending.set(id, item);
    if (
      !transmit({ type: "input", id, data: parts.map((p) => p.data).join("") })
    ) {
      failPending();
      socket?.close();
    }
  };
  function open() {
    if (disposed || ended || uncertain) return;
    clearTimeout(retryTimer);
    const ws = (socket = new Socket(url(cursor)));
    connected(false);
    ws.onopen = () => {
      lastMessage = Date.now();
      transmit({ type: "ping" });
    };
    ws.onerror = () => {}; // close performs recovery and reports uncertain writes
    ws.onmessage = (e) => {
      if (disposed || ws !== socket) return;
      lastMessage = Date.now();
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        ws.close();
        return;
      }
      if (m.type === "ack") {
        const item = pending.get(m.id);
        if (item) {
          clearTimeout(item.timer);
          pending.delete(m.id);
          item.resolve(true);
        }
      } else if (m.type === "output") {
        outputQueue = outputQueue
          .then(async () => {
            if (disposed || ws !== socket) return;
            await output(m);
            if (disposed || ws !== socket) return;
            cursor = m.cursor;
            ended = m.exited;
            attempts = 0;
            transmit({ type: "output-ack", cursor, frame: m.frame });
            connected(ws.readyState === 1 && !uncertain && !ended);
          })
          .catch(() => {
            error("终端画面同步失败，请重新连接。");
            ws.close();
          });
      } else if (m.type === "error") {
        error(m.error);
      }
    };
    ws.onclose = async (e) => {
      if (disposed || ws !== socket) return;
      connected(false);
      failPending();
      if (e.code === 4003) {
        uncertain = true;
        expired();
        return;
      }
      if (ended || uncertain) return;
      if (e.code === 1008) {
        uncertain = true;
        error("终端请求被拒绝，请重新连接后核对状态。");
        return;
      }
      attempts++;
      try {
        // This is a recovery probe, not the steady-state output transport.
        await outputQueue;
        if (disposed || ws !== socket) return;
        const out = await check(cursor);
        if (disposed || ws !== socket) return;
        await output(out);
        cursor = out.cursor;
        ended = out.exited;
      } catch (e) {
        if (disposed || ws !== socket) return;
        if ([401, 403, 404].includes(e.status)) {
          uncertain = true;
          error(e.message);
          return;
        }
      }
      if (disposed || ended || uncertain || ws !== socket) return;
      if (attempts === 3) error("实时连接暂不可用，正在重连；未重新发送输入。");
      retryTimer = setTimeout(
        open,
        Math.min(5000, 250 * 2 ** Math.min(attempts, 4)),
      );
    };
  }
  open();
  heartbeat = setInterval(() => {
    if (disposed || ended || uncertain) return;
    if (socket?.readyState === 1) {
      if (Date.now() - lastMessage > 30000) socket.close();
      else transmit({ type: "ping" });
    }
  }, 10000);
  return {
    send(data) {
      if (disposed || ended || uncertain || socket?.readyState !== 1)
        return Promise.resolve(false);
      if (data.length > 32768) {
        error("单次输入过长，请分段粘贴。");
        return Promise.resolve(false);
      }
      if (batch.reduce((n, p) => n + p.data.length, 0) + data.length > 32768)
        flush();
      const promise = new Promise((resolve) => batch.push({ data, resolve }));
      // Coalesce same-task input without delaying an ordinary key by a timer.
      // Enter/escape/control keys still flush synchronously and preserve order.
      if (/[\x00-\x1f]/.test(data)) flush();
      else if (!batchScheduled) {
        batchScheduled = true;
        queueMicrotask(flush);
      }
      return promise;
    },
    resize(cols, rows) {
      transmit({ type: "resize", id: crypto.randomUUID(), cols, rows });
    },
    wake() {
      if (disposed || ended || uncertain) return;
      if (socket?.readyState === 1 && Date.now() - lastMessage < 15000)
        transmit({ type: "ping" });
      else if (socket?.readyState === 1 || socket?.readyState === 0)
        socket.close();
      else if (!socket || socket.readyState === 3) open();
    },
    close() {
      disposed = true;
      clearTimeout(retryTimer);
      batchScheduled = false;
      clearInterval(heartbeat);
      for (const p of batch) p.resolve(false);
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.resolve(false);
      }
      batch = [];
      pending.clear();
      socket?.close();
    },
  };
}
