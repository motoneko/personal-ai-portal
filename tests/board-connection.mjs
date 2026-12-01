import test from "node:test";
import assert from "node:assert/strict";
import { BoardConnection } from "../web/board-connection.js";

function harness(t, { acknowledge = true, request = async () => ({}) } = {}) {
  let now = 0,
    scene = [];
  const sockets = [],
    sent = [];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  const originals = new Map();
  function global(name, value) {
    originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  global("window", new EventTarget());
  global("navigator", { onLine: true });
  global("location", { href: "https://board.test/", protocol: "https:" });
  class Socket {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      sockets.push(this);
    }
    close() {
      this.readyState = 3;
    }
    receive(data) {
      this.onmessage?.({ data: JSON.stringify(data) });
    }
    send(data) {
      assert.equal(this.readyState, 1);
      const message = JSON.parse(data);
      if (message.type !== "patch") return;
      sent.push({ socket: this, at: now, ...message });
      if (acknowledge) setTimeout(() => this.ack(message), 2);
    }
    ack(message) {
      this.receive({ type: "ack", id: message.id, elements: message.elements });
    }
    snapshot() {
      this.receive({
        type: "snapshot",
        elements: [],
        clientId: "test",
        readOnly: false,
      });
    }
  }
  global("WebSocket", Socket);
  const connection = new BoardConnection({
    api: {
      getSceneElementsIncludingDeleted: () => scene,
      getAppState: () => ({}),
      updateScene: ({ elements }) => {
        if (elements) scene = elements;
      },
      getFiles: () => ({ image: { id: "image", dataURL: "test-image" } }),
      addFiles: () => {},
    },
    // Canvas merging is covered with the actual Excalidraw API in browser tests.
    reconcileElements: (local, incoming) => {
      const merged = new Map(local.map((e) => [e.id, e]));
      for (const e of incoming) {
        const prior = merged.get(e.id);
        if (
          !prior ||
          e.version > prior.version ||
          (e.version === prior.version && e.versionNonce <= prior.versionNonce)
        )
          merged.set(e.id, e);
      }
      return [...merged.values()];
    },
    captureUpdate: "NEVER",
    request,
    base: "/api",
    id: "board",
    name: "test",
    onStatus: () => {},
    onFatal: (message) => assert.fail(message),
  });
  t.after(() => {
    connection.dispose();
    for (const [name, descriptor] of originals)
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
  });
  sockets[0].snapshot();
  return {
    connection,
    sockets,
    sent,
    tick(ms) {
      now += ms;
      t.mock.timers.tick(ms);
    },
    draw(version, extra = {}, notify = true) {
      scene = [
        {
          id: "stroke",
          type: "freedraw",
          version,
          versionNonce: version,
          ...extra,
        },
      ];
      if (notify) connection.change(scene);
    },
  };
}

test("continuous 60 Hz drawing is sent before stopping, with a bounded rate and final version", (t) => {
  const h = harness(t);
  for (let i = 1; i <= 60; i++) {
    h.draw(i);
    h.tick(16);
  }
  assert.ok(h.sent.length >= 10, "continuous drawing must not starve sends");
  assert.ok(h.sent.length <= 21, "drawing must respect the 20 Hz send limit");
  for (let i = 1; i < h.sent.length; i++)
    assert.ok(h.sent[i].at - h.sent[i - 1].at >= 50);
  h.tick(100);
  h.tick(100);
  assert.equal(h.sent.at(-1).elements[0].version, 60);
  assert.equal(h.connection.pending.size, 0);
});

test("a remote update between a canvas mutation and onChange cannot swallow the final local point", (t) => {
  const h = harness(t, { acknowledge: false });
  h.draw(2, {
    points: [
      [0, 0],
      [1, 1],
    ],
  });
  h.tick(1);
  // Excalidraw mutates its scene before React delivers onChange. A socket ACK
  // can be processed in that gap, including on the final pointer movement.
  h.draw(
    3,
    {
      points: [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
    },
    false,
  );
  h.sockets[0].ack(h.sent[0]);
  h.draw(3, {
    points: [
      [0, 0],
      [1, 1],
      [2, 2],
    ],
  });
  h.tick(50);
  assert.equal(
    h.sent.length,
    2,
    "the unreported local mutation must remain queued",
  );
  assert.equal(h.sent[1].elements[0].version, 3);
  assert.equal(h.sent[1].elements[0].points.length, 3);
  h.sockets[0].ack(h.sent[1]);
  assert.equal(h.connection.pending.size, 0);
});

test("slow acknowledgements keep one batch in flight and coalesce to the newest stroke", (t) => {
  const h = harness(t, { acknowledge: false });
  for (let i = 1; i <= 60; i++) {
    h.draw(i);
    h.tick(16);
  }
  assert.equal(h.sent.length, 1);
  h.sockets[0].ack(h.sent[0]);
  h.tick(1);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].elements[0].version, 60);
  h.sockets[0].ack(h.sent[1]);
  assert.equal(h.connection.pending.size, 0);
});

test("offline strokes and the final version survive reconnect; disposed send timers stop", (t) => {
  const h = harness(t);
  h.connection.offline();
  for (let i = 1; i <= 30; i++) {
    h.draw(i);
    h.tick(16);
  }
  assert.equal(h.sent.length, 0);
  h.connection.online();
  h.sockets[1].snapshot();
  h.tick(1);
  h.tick(3);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].elements[0].version, 30);
  h.draw(31);
  h.connection.dispose();
  h.tick(100);
  assert.equal(h.sent.length, 1);
});

test("reconnect during an image upload resumes on the new socket", async (t) => {
  let finish;
  const upload = new Promise((resolve) => {
    finish = resolve;
  });
  const h = harness(t, { request: () => upload });
  h.draw(1, { type: "image", fileId: "image" });
  h.tick(1);
  h.connection.offline();
  h.connection.online();
  h.sockets[1].snapshot();
  finish({});
  await Promise.resolve();
  await Promise.resolve();
  h.tick(1);
  h.tick(3);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].socket, h.sockets[1]);
  assert.equal(h.connection.pending.size, 0);
});
