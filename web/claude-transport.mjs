// Recover the connection independently of command delivery. Unconfirmed input is
// discarded, never replayed; the original PTY remains the source of truth.
export function createClaudeTransport({
  url,
  output,
  connected,
  error,
  expired,
  check,
  status = () => {},
  notice = error,
  quality = () => {},
  isVisible = () => true,
  Socket = WebSocket,
}) {
  let socket,
    disposed = false,
    ended = false,
    blocked = false,
    authExpired = false,
    ready = false,
    cursor = -1,
    generation = 0;
  let batch = [],
    batchScheduled = false,
    retryTimer,
    connectTimer,
    probeController,
    attempts = 0,
    lastMessage = 0,
    started = 0,
    dimensions,
    pingStarted = null,
    phase = "connecting";
  const samples = [];
  function reportQuality() {
    const successes = samples.filter((s) => s.ok);
    quality({
      phase,
      latency: successes.at(-1)?.latency ?? null,
      loss: samples.length
        ? (samples.filter((s) => !s.ok).length / samples.length) * 100
        : null,
      samples: samples.length,
    });
  }
  function finishPing(ok) {
    if (pingStarted === null) return;
    if (isVisible()) {
      samples.push({ ok, latency: Math.max(0, Date.now() - pingStarted) });
      if (samples.length > 20) samples.shift();
    }
    pingStarted = null;
    reportQuality();
  }
  let outputQueue = Promise.resolve();
  const pending = new Map();
  const live = () => !disposed && !ended && !blocked;
  const setReady = (value) => {
    if (ready !== value) {
      ready = value;
      connected(value);
      if (value) phase = "connected";
      reportQuality();
    }
  };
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
  function ping() {
    if (!isVisible() || pingStarted !== null) return;
    pingStarted = Date.now();
    if (!transmit({ type: "ping" })) pingStarted = null;
  }
  const failPending = () => {
    const uncertain = pending.size > 0;
    batchScheduled = false;
    for (const part of batch) part.resolve(false);
    batch = [];
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.resolve(false);
    }
    pending.clear();
    if (uncertain && !disposed)
      notice(
        "断连前有输入未确认，未自动重发。连接恢复后请先查看终端结果，避免重复执行。",
      );
  };
  function retire() {
    generation++;
    pingStarted = null;
    clearTimeout(retryTimer);
    clearTimeout(connectTimer);
    probeController?.abort();
    probeController = null;
    const old = socket;
    socket = null;
    setReady(false);
    failPending();
    if (old) {
      // A dead network can leave close() in CLOSING indefinitely. Recovery must
      // not depend on receiving onclose; late events belong to the old socket.
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      try {
        old.close();
      } catch {}
    }
  }
  function stop(message, auth = false) {
    phase = "blocked";
    blocked = true;
    authExpired = auth;
    retire();
    status(message);
    reportQuality();
    if (auth) expired();
    else error(message);
  }
  async function probe(token) {
    const controller = new AbortController();
    probeController = controller;
    let timer, abortListener;
    try {
      await outputQueue;
      if (!live() || token !== generation || ready || controller.signal.aborted)
        return;
      // Only diagnose terminal/auth expiry. Recovery output comes exclusively
      // from the socket, so a delayed HTTP response cannot overwrite new output.
      await Promise.race([
        check(cursor, controller.signal),
        new Promise((_, reject) => {
          abortListener = () => reject(Error("probe aborted"));
          controller.signal.addEventListener("abort", abortListener, {
            once: true,
          });
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(Error("probe timeout"));
          }, 5000);
        }),
      ]);
    } catch (e) {
      if (!live() || token !== generation || ready || controller.signal.aborted)
        return;
      if (e.status === 401) stop("登录已过期，请重新登录", true);
      else if ([403, 404].includes(e.status)) stop(e.message);
    } finally {
      clearTimeout(timer);
      if (abortListener)
        controller.signal.removeEventListener("abort", abortListener);
      if (probeController === controller) probeController = null;
    }
  }
  function recover(immediate = false, countLoss = true) {
    if (!live()) return;
    if (countLoss) finishPing(false);
    phase = "reconnecting";
    retire();
    reportQuality();
    attempts++;
    status(`连接已中断，正在自动重连（第 ${attempts} 次）…`);
    const token = generation;
    void probe(token);
    retryTimer = setTimeout(
      async () => {
        // Finish an already-started xterm write before choosing the resume cursor.
        await outputQueue;
        if (live() && token === generation && !socket) open(token);
      },
      immediate ? 0 : Math.min(5000, 250 * 2 ** Math.min(attempts, 5)),
    );
  }
  const flush = () => {
    batchScheduled = false;
    if (!batch.length) return;
    if (!ready || pending.size >= 32) {
      recover();
      return;
    }
    const parts = batch;
    batch = [];
    const id = crypto.randomUUID();
    pending.set(id, {
      resolve: (ok) => parts.forEach((p) => p.resolve(ok)),
      timer: setTimeout(() => recover(), 15000),
    });
    if (
      !transmit({ type: "input", id, data: parts.map((p) => p.data).join("") })
    )
      recover();
  };
  function open(token = generation) {
    if (!live() || token !== generation || socket) return;
    clearTimeout(retryTimer);
    let ws;
    try {
      ws = socket = new Socket(url(cursor));
    } catch {
      recover();
      return;
    }
    started = Date.now();
    // Bound both the handshake and the wait for the first output frame.
    connectTimer = setTimeout(() => {
      if (socket === ws) recover();
    }, 10000);
    ws.onopen = () => {
      if (!live() || socket !== ws) return;
      lastMessage = Date.now();
      ping();
    };
    ws.onerror = () => {
      if (socket === ws) recover();
    };
    ws.onmessage = (e) => {
      if (disposed || ws !== socket) return;
      lastMessage = Date.now();
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        recover();
        return;
      }
      if (m.type === "pong") finishPing(true);
      else if (m.type === "ack") {
        const item = pending.get(m.id);
        if (item) {
          clearTimeout(item.timer);
          pending.delete(m.id);
          item.resolve(true);
        }
      } else if (m.type === "output") {
        clearTimeout(connectTimer);
        outputQueue = outputQueue
          .then(async () => {
            if (disposed || ws !== socket) return;
            await output(m);
            if (disposed) return;
            // The write may finish after disconnect. Retain its cursor so it is
            // not appended twice on the next connection.
            cursor = m.cursor;
            ended = m.exited;
            if (ended) {
              phase = "ended";
              retire();
              reportQuality();
              status("终端已结束 · 会话可重新打开");
              return;
            }
            if (ws !== socket) return;
            transmit({ type: "output-ack", cursor, frame: m.frame });
            if (ws.readyState === 1) {
              const wasReady = ready;
              attempts = 0;
              setReady(true);
              status("");
              probeController?.abort();
              if (!wasReady && dimensions)
                transmit({
                  type: "resize",
                  id: crypto.randomUUID(),
                  ...dimensions,
                });
            }
          })
          .catch(() => {
            cursor = -1; // A partial render must recover from a clean snapshot.
            if (socket === ws) recover();
          });
      } else if (m.type === "error") notice(m.error);
    };
    ws.onclose = (e) => {
      if (disposed || ws !== socket) return;
      if (e.code === 4003) stop("登录已过期，请重新登录", true);
      else if (e.code === 1008) stop("终端请求被拒绝，请核对状态后重新连接。");
      else if (live()) recover();
    };
  }
  connected(false);
  reportQuality();
  status("正在连接终端…");
  open();
  const heartbeat = setInterval(() => {
    if (!live()) return;
    if (socket?.readyState === 1) {
      if (!isVisible()) pingStarted = null;
      if (
        Date.now() - lastMessage > 30000 ||
        (pingStarted !== null && Date.now() - pingStarted >= 15000)
      )
        recover(true);
      else ping();
    } else if (socket?.readyState === 2 || socket?.readyState === 3)
      recover(true);
  }, 5000);
  return {
    send(data) {
      if (!live() || !ready || socket?.readyState !== 1)
        return Promise.resolve(false);
      if (data.length > 32768) {
        notice("单次输入过长，请分段粘贴。");
        return Promise.resolve(false);
      }
      if (batch.reduce((n, p) => n + p.data.length, 0) + data.length > 32768)
        flush();
      if (!ready) return Promise.resolve(false);
      const promise = new Promise((resolve) => batch.push({ data, resolve }));
      if (/[\x00-\x1f]/.test(data)) flush();
      else if (!batchScheduled) {
        batchScheduled = true;
        queueMicrotask(flush);
      }
      return promise;
    },
    resize(cols, rows) {
      dimensions = { cols, rows };
      if (ready)
        transmit({ type: "resize", id: crypto.randomUUID(), ...dimensions });
    },
    wake(force = false) {
      if (force && blocked && !authExpired) {
        blocked = false;
        cursor = -1;
      }
      if (!live()) return;
      if (
        !force &&
        socket?.readyState === 1 &&
        Date.now() - lastMessage < 15000
      )
        ping();
      else if (
        !force &&
        socket?.readyState === 0 &&
        Date.now() - started < 10000
      )
        return;
      else recover(true, !force);
    },
    suspend() {
      pingStarted = null;
    },
    close() {
      disposed = true;
      retire();
      clearInterval(heartbeat);
    },
  };
}
