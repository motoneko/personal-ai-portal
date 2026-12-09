import { WebSocketServer, WebSocket } from "ws";

// A bounded window of render-acknowledged frames per client. A slow browser
// recovers from the existing terminal snapshot without blocking other clients.
export function attachSockets(server, { authenticate, terminals, route }) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 65536,
    perMessageDeflate: false,
  });
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => {});
    try {
      authenticate(req, Buffer.alloc(0));
      const url = new URL(req.url, "http://runtime");
      const match = url.pathname.match(
        /^\/terminals\/([a-f0-9-]{36})\/socket$/,
      );
      const cursor = Number(url.searchParams.get("cursor") ?? -1);
      if (!match || !Number.isSafeInteger(cursor) || cursor < -1)
        throw Error("path");
      const terminal = terminals.get(match[1]);
      if (!terminal || wss.clients.size >= 8 || terminal.listeners.size >= 4)
        throw Error("unavailable");
      wss.handleUpgrade(req, socket, head, (ws) =>
        connect(ws, terminal, cursor),
      );
    } catch {
      socket.end(
        "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
      );
    }
  });
  function connect(ws, terminal, cursor) {
    let timer,
      deadline,
      frame = 0,
      pending = [],
      pendingBytes = 0,
      flushing = false,
      first = true,
      sentExit = false,
      queued = 0;
    let resizes = Promise.resolve();
    const base = "/terminals/" + terminal.id;
    const send = (value) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 1 << 20) return ws.close(4008, "slow connection");
      ws.send(JSON.stringify(value));
    };
    const schedule = () => {
      if (
        !timer &&
        pending.length < 16 &&
        pendingBytes < 262144 &&
        !flushing &&
        ws.readyState === WebSocket.OPEN
      )
        timer = setImmediate(flush);
    };
    async function flush() {
      timer = null;
      if (
        pending.length >= 16 ||
        pendingBytes >= 262144 ||
        ws.readyState !== WebSocket.OPEN
      )
        return;
      flushing = true;
      try {
        if (
          !first &&
          terminal.cursor === cursor &&
          terminal.exited === sentExit
        )
          return;
        const out = await route(
          "GET",
          new URL(base + "/output?cursor=" + cursor, "http://runtime"),
          {},
        );
        if (ws.readyState !== WebSocket.OPEN) return;
        first = false;
        sentExit = out.exited;
        cursor = out.cursor;
        const size = Buffer.byteLength(out.data);
        pending.push({ frame: ++frame, cursor, size });
        pendingBytes += size;
        send({ type: "output", frame, ...out });
        if (!deadline)
          deadline = setTimeout(
            () => ws.close(4008, "render acknowledgement timeout"),
            30000,
          );
      } catch {
        ws.close(1011, "output unavailable");
      } finally {
        flushing = false;
        if (terminal.cursor !== cursor || terminal.exited !== sentExit)
          schedule();
      }
    }
    terminal.listeners.add(schedule);
    ws.on("error", () => {});
    ws.on("close", () => {
      clearImmediate(timer);
      clearTimeout(deadline);
      terminal.listeners.delete(schedule);
    });
    ws.on("message", (raw, binary) => {
      if (binary || ++queued > 64) return ws.close(1008, "invalid input");
      let m;
      try {
        m = JSON.parse(raw.toString());
        if (!m || typeof m !== "object") throw Error("invalid message");
      } catch {
        queued--;
        return ws.close(1008, "invalid input");
      }
      const process = async () => {
        try {
          if (ws.readyState !== WebSocket.OPEN) return;
          if (m.type === "output-ack") {
            const index = pending.findIndex(
              (p) => p.frame === m.frame && p.cursor === m.cursor,
            );
            if (index < 0) throw Error("invalid cursor");
            for (const p of pending.splice(0, index + 1))
              pendingBytes -= p.size;
            clearTimeout(deadline);
            deadline = null;
            if (pending.length)
              deadline = setTimeout(
                () => ws.close(4008, "render acknowledgement timeout"),
                30000,
              );
            if (sentExit && !pending.length) ws.close(1000, "terminal ended");
            else schedule();
          } else if (m.type === "input" || m.type === "resize") {
            const result = await route(
              "POST",
              new URL(base + "/" + m.type, "http://runtime"),
              m,
            );
            send({ type: "ack", id: m.id, ...result });
          } else if (m.type === "ping") {
            send({ type: "pong" });
          } else throw Error("invalid message");
        } catch (e) {
          if (e.status) send({ type: "error", error: e.message });
          ws.close(1008, "command rejected");
        } finally {
          queued--;
        }
      };
      // Resize waits for the headless screen to drain. It must not hold up
      // keystrokes, Ctrl-C, render acknowledgements or heartbeat responses.
      // Input routes write to the PTY synchronously, preserving arrival order.
      if (m.type === "resize") resizes = resizes.then(process);
      else void process();
    });
    schedule();
  }
  return () => {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
  };
}
