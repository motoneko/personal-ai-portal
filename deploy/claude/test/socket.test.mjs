import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import { attachSockets } from "../socket.mjs";

test("a draining resize does not block ordered input, Ctrl-C or heartbeat", async () => {
  const id = randomUUID(),
    inputs = [],
    frames = [];
  let release,
    entered,
    resized = false;
  const gate = new Promise((r) => {
    release = r;
  });
  const started = new Promise((r) => {
    entered = r;
  });
  const terminal = { id, cursor: 0, exited: false, listeners: new Set() };
  const server = http.createServer();
  const close = attachSockets(server, {
    authenticate: () => {},
    terminals: new Map([[id, terminal]]),
    route: async (method, url, body) => {
      if (method === "GET")
        return { cursor: 0, data: "ready", cols: 80, rows: 24, exited: false };
      if (url.pathname.endsWith("/resize")) {
        entered();
        await gate;
        resized = true;
      } else if (url.pathname.endsWith("/input")) inputs.push(body.data);
      return { ok: true };
    },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const ws = new WebSocket(
    `ws://127.0.0.1:${server.address().port}/terminals/${id}/socket?cursor=-1`,
  );
  const received = (predicate) =>
    new Promise((resolve, reject) => {
      if (frames.some(predicate)) return resolve();
      const listener = (raw) => {
        if (!predicate(JSON.parse(raw))) return;
        clearTimeout(timeout);
        ws.off("message", listener);
        resolve();
      };
      const timeout = setTimeout(() => {
        ws.off("message", listener);
        reject(Error("message blocked by pending resize"));
      }, 2000);
      ws.on("message", listener);
    });
  ws.on("message", (raw) => frames.push(JSON.parse(raw)));
  try {
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    const send = (m) => ws.send(JSON.stringify(m));
    send({ type: "resize", id: randomUUID(), cols: 90, rows: 30 });
    await started;
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    ["a", "b", "\x03"].forEach((data, i) =>
      send({ type: "input", id: ids[i], data }),
    );
    send({ type: "ping" });
    await received((m) => m.type === "pong");
    await received((m) => m.type === "ack" && m.id === ids[2]);
    assert.deepEqual(inputs, ["a", "b", "\x03"]);
    assert.equal(
      resized,
      false,
      "input must complete before the output drain is released",
    );
    release();
    await received((m) => m.type === "ack" && !ids.includes(m.id));
    assert.equal(resized, true);
  } finally {
    release();
    ws.terminate();
    close();
    await new Promise((r) => server.close(r));
  }
});
