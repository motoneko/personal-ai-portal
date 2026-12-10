import { test } from "node:test";
import assert from "node:assert/strict";
import { createClaudeTransport } from "../web/claude-transport.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(t, overrides = {}) {
  const sockets = [],
    errors = [],
    outputs = [],
    states = [];
  class Socket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.sent = [];
      sockets.push(this);
    }
    open() {
      this.readyState = 1;
      this.onopen?.();
    }
    send(raw) {
      this.sent.push(JSON.parse(raw));
    }
    receive(m) {
      this.onmessage?.({ data: JSON.stringify(m) });
    }
    close(code = 1006) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      void this.onclose?.({ code });
    }
  }
  const transport = createClaudeTransport({
    Socket,
    url: (cursor) => "ws://test/socket?cursor=" + cursor,
    output: async (m) => outputs.push(m),
    connected: (s) => states.push(s),
    error: (e) => errors.push(e),
    expired: () => errors.push("expired"),
    check: async (cursor) => ({ cursor, data: "", exited: false }),
    ...overrides,
  });
  t.after(() => transport.close());
  const first = sockets[0];
  first.open();
  first.receive({
    type: "output",
    cursor: 7,
    reset: true,
    data: "ready",
    exited: false,
  });
  return { transport, sockets, first, errors, outputs, states };
}
test("input continues before prior acknowledgements; pushed output has no polling delay", async (t) => {
  const f = setup(t);
  await wait(1);
  const a = f.transport.send("a");
  await wait(20);
  const b = f.transport.send("b");
  await wait(20);
  const inputs = f.first.sent.filter((m) => m.type === "input");
  assert.deepEqual(
    inputs.map((m) => m.data),
    ["a", "b"],
    "both inputs must reach the socket before either ACK",
  );
  assert.equal(
    f.first.sent.some((m) => m.type === "output-ack" && m.cursor === 7),
    true,
  );
  f.first.receive({ type: "output", cursor: 8, data: "ab", exited: false });
  await wait(1);
  assert.equal(f.outputs.at(-1).data, "ab");
  for (const m of inputs) f.first.receive({ type: "ack", id: m.id });
  assert.deepEqual(await Promise.all([a, b]), [true, true]);
});
test("batched keys preserve order; Enter flushes immediately", async (t) => {
  const f = setup(t);
  await wait(1);
  const values = ["中", "文", "\r"].map((s) => f.transport.send(s));
  const input = f.first.sent.find((m) => m.type === "input");
  assert.equal(input.data, "中文\r");
  f.first.receive({ type: "ack", id: input.id });
  assert.deepEqual(await Promise.all(values), [true, true, true]);
});
test("ordinary keys flush in a microtask without a timer; close discards unsent input", async (t) => {
  const f = setup(t);
  await wait(1);
  const result = f.transport.send("x");
  await Promise.resolve();
  const input = f.first.sent.find((m) => m.type === "input");
  assert.equal(input?.data, "x");
  f.first.receive({ type: "ack", id: input.id });
  assert.equal(await result, true);
  const discarded = f.transport.send("never-send");
  f.transport.close();
  await Promise.resolve();
  assert.equal(await discarded, false);
  assert.equal(f.first.sent.filter((m) => m.type === "input").length, 1);
});
test("lost input receipt automatically reconnects without replaying the command", async (t) => {
  const f = setup(t);
  await wait(1);
  const result = f.transport.send("run\r");
  f.first.close();
  assert.equal(await result, false);
  await wait(550);
  assert.equal(f.sockets.length, 2);
  const next = f.sockets[1];
  next.open();
  next.receive({ type: "output", cursor: 8, data: "ran once", exited: false });
  await wait(1);
  assert.equal(f.states.at(-1), true);
  assert.equal(next.sent.filter((m) => m.type === "input").length, 0);
  assert.match(f.errors[0], /输入未确认/);
  const followup = f.transport.send("new");
  await Promise.resolve();
  const sent = next.sent.find((m) => m.type === "input");
  next.receive({ type: "ack", id: sent.id });
  assert.equal(await followup, true);
});
test("foreground reconnect uses rendered cursor and sends no old inputs", async (t) => {
  const f = setup(t);
  await wait(1);
  f.first.close();
  await wait(1);
  f.transport.wake();
  await wait(5);
  assert.equal(f.sockets.length, 2);
  assert.match(f.sockets[1].url, /cursor=7$/);
  assert.equal(f.sockets[1].sent.filter((m) => m.type === "input").length, 0);
});
test("session revocation blocks reconnect and clears connection state", async (t) => {
  const f = setup(t);
  await wait(1);
  f.first.close(4003);
  f.transport.wake();
  assert.equal(f.sockets.length, 1);
  assert.ok(f.errors.includes("expired"));
  assert.equal(f.states.at(-1), false);
});

test("reconnect waits for rendering before reading the recovery cursor", async (t) => {
  let ws, release, checkCursor;
  class Socket {
    constructor() {
      ws = this;
      this.readyState = 1;
      this.bufferedAmount = 0;
    }
    send() {}
    close() {
      this.readyState = 3;
      void this.onclose?.({ code: 1006 });
    }
  }
  const transport = createClaudeTransport({
    Socket,
    url: () => "",
    output: () => new Promise((r) => (release = r)),
    connected: () => {},
    error: () => {},
    expired: () => {},
    check: async (cursor) => {
      checkCursor = cursor;
      throw Object.assign(Error("gone"), { status: 404 });
    },
  });
  t.after(() => transport.close());
  ws.onmessage({
    data: JSON.stringify({
      type: "output",
      cursor: 9,
      frame: 1,
      data: "last chunk",
      exited: false,
    }),
  });
  await wait(1);
  ws.close();
  await wait(1);
  assert.equal(checkCursor, undefined);
  release();
  await wait(1);
  assert.equal(checkCursor, 9);
});

const drain = async () => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};
test("hung recovery probe cannot block retries and is aborted after recovery", async (t) => {
  let signal;
  const f = setup(t, {
    check: async (_cursor, s) => {
      signal = s;
      return new Promise(() => {});
    },
  });
  await wait(1);
  f.first.close();
  await wait(550);
  assert.equal(f.sockets.length, 2);
  f.sockets[1].open();
  f.sockets[1].receive({
    type: "output",
    cursor: 9,
    data: "resumed",
    exited: false,
  });
  await wait(1);
  assert.equal(f.states.at(-1), true);
  assert.equal(signal.aborted, true);
});
test("stuck connecting and CLOSING sockets cannot strand recovery", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const f = setup(t);
  await drain();
  f.first.close = () => {
    f.first.readyState = 2;
  }; // no close callback
  t.mock.timers.tick(35001);
  await drain();
  t.mock.timers.tick(1);
  await drain();
  assert.equal(f.sockets.length, 2);
  assert.equal(f.first.readyState, 2);
  t.mock.timers.tick(10001);
  await drain();
  t.mock.timers.tick(1100);
  await drain();
  assert.equal(
    f.sockets.length,
    3,
    "handshake timeout must retry without onclose",
  );
});
test("an open socket with no first output times out; input stays disabled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const f = setup(t);
  await drain();
  f.first.close();
  await drain();
  t.mock.timers.tick(501);
  await drain();
  const next = f.sockets[1];
  next.open();
  assert.equal(await f.transport.send("must-not-send"), false);
  t.mock.timers.tick(10001);
  await drain();
  t.mock.timers.tick(1100);
  await drain();
  assert.equal(f.sockets.length, 3);
});
test("ACK timeout recovers and the old socket can never commit late output", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const f = setup(t);
  await drain();
  const result = f.transport.send("run\r");
  const late = f.first.onmessage;
  t.mock.timers.tick(15001);
  await drain();
  assert.equal(await result, false);
  t.mock.timers.tick(501);
  await drain();
  const next = f.sockets[1];
  next.open();
  next.receive({ type: "output", cursor: 20, data: "latest", exited: false });
  await drain();
  late({ data: JSON.stringify({ type: "output", cursor: 8, data: "stale" }) });
  await drain();
  assert.equal(f.outputs.at(-1).data, "latest");
  assert.equal(
    next.sent.some((m) => m.type === "input"),
    false,
  );
});
test("HTTP authentication expiry stops retries, even when websocket close has no auth code", async (t) => {
  const f = setup(t, {
    check: async () => {
      throw Object.assign(Error("expired"), { status: 401 });
    },
  });
  await wait(1);
  f.first.close();
  await wait(10);
  f.transport.wake(true);
  await wait(5);
  assert.equal(f.sockets.length, 1);
  assert.ok(f.errors.includes("expired"));
});
test("recovery sends current dimensions once the terminal is ready", async (t) => {
  const f = setup(t);
  await wait(1);
  f.first.close();
  f.transport.resize(90, 35);
  f.transport.wake();
  await wait(5);
  const next = f.sockets[1];
  next.open();
  next.receive({ type: "output", cursor: 8, data: "", exited: false });
  await wait(1);
  assert.ok(
    next.sent.some(
      (m) => m.type === "resize" && m.cols === 90 && m.rows === 35,
    ),
  );
});

import { terminalText } from "../web/claude-copy.mjs";
test("copy joins soft wraps while preserving real line breaks and Unicode", () => {
  const rows = [
    { text: "first line ", isWrapped: false },
    { text: "中文 😀   ", isWrapped: true },
    { text: "next line   ", isWrapped: false },
    { text: "   ", isWrapped: false },
  ].map((r) => ({
    ...r,
    translateToString: (trim) => (trim ? r.text.trimEnd() : r.text),
  }));
  const term = {
    rows: 2,
    getSelection: () => "选中内容",
    buffer: {
      active: { viewportY: 1, length: rows.length, getLine: (i) => rows[i] },
    },
  };
  assert.equal(terminalText(term, "all"), "first line 中文 😀\nnext line");
  assert.equal(terminalText(term, "screen"), "中文 😀\nnext line");
  assert.equal(terminalText(term, "selection"), "选中内容");
});

test("quality uses bounded heartbeat RTT/loss samples and excludes background pauses", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  const quality = [];
  let visible = true;
  const f = setup(t, {
    quality: (m) => quality.push(m),
    isVisible: () => visible,
  });
  await drain();
  t.mock.timers.tick(120);
  f.first.receive({ type: "pong" });
  assert.deepEqual(quality.at(-1), {
    phase: "connected",
    latency: 120,
    loss: 0,
    samples: 1,
  });
  t.mock.timers.tick(4880); // next heartbeat
  t.mock.timers.tick(15001);
  await drain();
  assert.equal(quality.at(-1).phase, "reconnecting");
  assert.equal(quality.at(-1).loss, 50);
  assert.equal(quality.at(-1).samples, 2);
  t.mock.timers.tick(1);
  await drain();
  const next = f.sockets[1];
  next.open();
  next.receive({ type: "output", cursor: 9, data: "", exited: false });
  await drain();
  visible = false;
  f.transport.suspend();
  t.mock.timers.tick(20000);
  await drain();
  next.receive({ type: "pong" });
  assert.equal(
    quality.at(-1).samples,
    2,
    "background pause must not appear as packet loss",
  );
  visible = true;
  next.receive({ type: "pong" });
  for (let i = 0; i < 22; i++) {
    t.mock.timers.tick(5000);
    await drain();
    next.receive({ type: "pong" });
  }
  assert.equal(quality.at(-1).samples, 20);
  assert.equal(
    quality.at(-1).loss,
    0,
    "old loss must age out of the 20-sample window",
  );
});
