import { test } from "node:test";
import assert from "node:assert/strict";
import { createClaudeTransport } from "../web/claude-transport.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function setup(t) {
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
test("lost input receipt stops automatic reconnect and never replays the command", async (t) => {
  const f = setup(t);
  await wait(1);
  const result = f.transport.send("run\r");
  f.first.close();
  assert.equal(await result, false);
  await wait(10);
  f.transport.wake();
  assert.equal(f.sockets.length, 1);
  assert.match(f.errors[0], /输入未确认/);
});
test("foreground reconnect uses rendered cursor and sends no old inputs", async (t) => {
  const f = setup(t);
  await wait(1);
  f.first.close();
  await wait(1);
  f.transport.wake();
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
