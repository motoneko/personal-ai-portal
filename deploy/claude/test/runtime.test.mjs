import { test } from "node:test";
import pty from "node-pty";
import WebSocket from "ws";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes, randomUUID } from "node:crypto";
import { createRuntime, signature, childEnvironment } from "../server.mjs";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function setup(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "claude-test-")),
    key = randomBytes(32).toString("hex");
  const fixture = join(dir, "cli");
  writeFileSync(
    fixture,
    `#!/usr/bin/python3\nimport os,sys,tty,json,time\nprint('ARGS:'+json.dumps(sys.argv[1:]),flush=True)\nprint('ENV:'+json.dumps(dict(os.environ)),flush=True)\ntty.setraw(0)\nprint('READY',flush=True)\nwhile True:\n c=os.read(0,4096)\n if b'EXIT' in c: sys.exit(0)\n if b'FLOOD' in c:\n  for i in range(2000): print('line'+str(i)+'x'*300,flush=True)\n else: os.write(1,b'ECHO:'+c)\n`,
    { mode: 0o700 },
  );
  const options = {
    state: join(dir, "state"),
    home: join(dir, "home"),
    workspace: join(dir, "workspaces"),
    key,
    executable: fixture,
    spawn: (exe, args, opts) =>
      pty.spawn("/usr/bin/python3", [exe, ...args], opts),
    execStatus: async () => ({
      stdout: JSON.stringify({
        loggedIn: true,
        authMethod: "claude.ai",
        accessToken: "NEVER-RETURN-ME",
      }),
    }),
    ...overrides,
  };
  const runtime = createRuntime(options);
  await new Promise((r) => runtime.server.listen(0, "127.0.0.1", r));
  t.after(() => runtime.close());
  const base = "http://127.0.0.1:" + runtime.server.address().port;
  async function request(path, body, overrides = {}) {
    const method = body === undefined ? "GET" : "POST",
      raw = body === undefined ? "" : JSON.stringify(body),
      stamp = String(Date.now()),
      nonce = randomBytes(32).toString("hex");
    const headers = {
      "X-Claude-Time": stamp,
      "X-Claude-Nonce": nonce,
      "X-Claude-Signature": signature(key, method, path, stamp, nonce, raw),
      ...overrides,
    };
    const response = await fetch(base + path, {
      method,
      headers,
      body: raw || undefined,
    });
    return { status: response.status, data: await response.json(), headers };
  }
  async function until(path, predicate) {
    let last;
    for (let i = 0; i < 100; i++) {
      const out = await request(path);
      last = out.data;
      if (predicate(out.data)) return out.data;
      await wait(30);
    }
    throw new Error("timed out: " + path + " " + JSON.stringify(last));
  }
  return { ...options, dir, base, request, until, runtime };
}
test("signed portal gateway denies missing, forged and replayed requests", async (t) => {
  const f = await setup(t);
  assert.equal((await fetch(f.base + "/projects")).status, 403);
  assert.equal(
    (
      await f.request("/projects", undefined, {
        "X-Claude-Signature": "0".repeat(64),
      })
    ).status,
    403,
  );
  const valid = await f.request("/projects");
  assert.equal(valid.status, 200);
  assert.equal(
    (await fetch(f.base + "/projects", { headers: valid.headers })).status,
    403,
  );
  assert.equal((await f.request("/agent/enroll", {})).status, 404);
  assert.equal((await f.request("/exec", { command: "id" })).status, 404);
  assert.equal((await f.request("/status")).data.auth.accessToken, undefined);
  assert.deepEqual(
    Object.keys(childEnvironment("/home/test")).filter((k) =>
      /TOKEN|KEY|BASE_URL|PROXY/.test(k),
    ),
    [],
  );
});
test("real PTY: projects, pagination, input deduplication, snapshot reconnect, archive and stop", async (t) => {
  const f = await setup(t),
    p = (await f.request("/projects", { name: "学习工程" })).data;
  for (let i = 0; i < 7; i++)
    assert.equal(
      (await f.request("/sessions", { project: p.id, name: "会话" + i }))
        .status,
      200,
    );
  const first = (await f.request("/sessions?project=" + p.id)).data;
  assert.equal(first.sessions.length, 5);
  assert.equal(first.more, true);
  assert.equal(
    (await f.request("/sessions?project=" + p.id + "&offset=5")).data.sessions
      .length,
    2,
  );
  const s = first.sessions[0],
    start = await f.request(`/sessions/${s.id}/start`, {});
  assert.equal(start.status, 200);
  const path = `/terminals/${s.id}`;
  let output = await f.until(path + "/output", (o) =>
    o.data?.includes("READY"),
  );
  assert.match(output.data, /--session-id/);
  assert.match(output.data, /--dangerously-skip-permissions/);
  assert.doesNotMatch(output.data, /CLAUDE_GATEWAY_KEY|ANTHROPIC_AUTH_TOKEN/);
  assert.equal((await f.request("/auth/login", {})).status, 409);
  assert.equal(
    (await f.request(`/sessions/${first.sessions[1].id}/start`, {})).status,
    409,
  );
  assert.equal(
    (await f.request(path + "/resize", { cols: 0, rows: 30 })).status,
    400,
  );
  assert.equal(
    (await f.request(path + "/resize", { cols: 80, rows: 24 })).status,
    200,
  );
  const input = { id: randomUUID(), data: "hello-中文" };
  await f.request(path + "/input", input);
  await f.request(path + "/input", input);
  output = await f.until(path + "/output", (o) =>
    o.data?.includes("ECHO:hello-中文"),
  );
  assert.equal(output.data.match(/ECHO:hello-中文/g).length, 1);
  assert.equal(
    (await f.request(path + "/output?cursor=" + output.cursor)).data.data,
    "",
  );
  assert.equal((await f.request(path + "/output?cursor=-1")).data.reset, true);
  await f.request(path + "/input", { id: randomUUID(), data: "FLOOD" });
  output = await f.until(
    path + "/output?cursor=0",
    (o) => o.reset && o.data?.includes("line1999"),
  );
  assert.ok(output.data.length < 600000);
  assert.equal((await f.request(`/sessions/${s.id}/archive`, {})).status, 409);
  await f.request(path + "/stop", {});
  await f.until(path + "/output", (o) => o.exited);
  assert.equal((await f.request(`/sessions/${s.id}/archive`, {})).status, 200);
  assert.equal((await f.request(`/sessions/${s.id}/start`, {})).status, 409);
  assert.equal(
    (await f.request("/sessions?project=" + p.id + "&archived=1")).data
      .sessions[0].id,
    s.id,
  );
  await f.request(`/sessions/${s.id}/archive`, { archived: false });
  const transcript = join(f.home, ".claude", "projects", "example");
  mkdirSync(transcript, { recursive: true });
  writeFileSync(join(transcript, s.id + ".jsonl"), "{}\n");
  await f.request(`/sessions/${s.id}/start`, {});
  output = await f.until(path + "/output", (o) => o.data?.includes("READY"));
  assert.match(output.data, /--resume/);
  assert.match(output.data, /--dangerously-skip-permissions/);
});
test("login screen is ephemeral; workspace paths cannot escape via symlinks", async (t) => {
  const f = await setup(t),
    login = (await f.request("/auth/login", {})).data,
    path = `/terminals/${login.id}`;
  assert.match(
    (await f.until(path + "/output", (o) => o.data?.includes("READY"))).data,
    /auth.*login.*--claudeai/,
  );
  assert.doesNotMatch(
    (await f.request(path + "/output")).data.data,
    /--dangerously-skip-permissions/,
  );
  await f.request(path + "/input", { id: randomUUID(), data: "PRIVATE-CODE" });
  await f.until(path + "/output", (o) => o.data?.includes("PRIVATE-CODE"));
  await f.request(path + "/input", { id: randomUUID(), data: "EXIT" });
  const out = await f.until(path + "/output", (o) => o.exited);
  assert.doesNotMatch(out.data, /PRIVATE-CODE/);
  assert.equal(
    (await f.request("/sessions", { project: "../../root", name: "escape" }))
      .status,
    400,
  );
  const p = (await f.request("/projects", { name: "project" })).data;
  assert.equal(
    (await f.request("/projects", { name: "bad\nname" })).status,
    400,
  );
  const id = randomUUID();
  const dbfile = join(f.state, "sessions.sqlite");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbfile);
  db.prepare("INSERT INTO projects VALUES(?,?,?)").run(
    id,
    "symlink",
    Date.now(),
  );
  db.close();
  symlinkSync(f.home, join(f.workspace, id));
  assert.equal(
    (await f.request("/sessions", { project: id, name: "escape" })).status,
    400,
  );
});
test("managed policy uses official service only and disables external remote control", () => {
  const policy = JSON.parse(
    readFileSync(
      existsSync("/etc/claude-code/managed-settings.json")
        ? "/etc/claude-code/managed-settings.json"
        : new URL("../managed-settings.json", import.meta.url),
    ),
  );
  assert.notEqual(policy.permissions?.disableBypassPermissionsMode, "disable");
  assert.equal(policy.disableRemoteControl, true);
  assert.deepEqual(policy.allowedProviders, ["anthropic"]);
  assert.equal(policy.forceLoginMethod, "claudeai");
});

test("live terminal pushes output, pipelines input, deduplicates and resumes by cursor", async (t) => {
  const f = await setup(t),
    p = (await f.request("/projects", { name: "live" })).data;
  const s = (await f.request("/sessions", { project: p.id, name: "socket" }))
    .data;
  await f.request(`/sessions/${s.id}/start`, {});
  await f.until(`/terminals/${s.id}/output`, (o) => o.data?.includes("READY"));
  async function connect(cursor) {
    const path = `/terminals/${s.id}/socket?cursor=${cursor}`,
      stamp = String(Date.now()),
      nonce = randomBytes(32).toString("hex");
    const ws = new WebSocket(f.base.replace("http:", "ws:") + path, {
      headers: {
        "X-Claude-Time": stamp,
        "X-Claude-Nonce": nonce,
        "X-Claude-Signature": signature(f.key, "GET", path, stamp, nonce, ""),
      },
    });
    const frames = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw);
      frames.push(m);
      if (m.type === "output")
        ws.send(
          JSON.stringify({
            type: "output-ack",
            cursor: m.cursor,
            frame: m.frame,
          }),
        );
    });
    ws.on("error", () => {});
    t.after(() => ws.terminate());
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return { ws, frames };
  }
  const { ws, frames } = await connect(-1);
  const until = async (predicate) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await wait(20);
    }
    assert.fail("live frame timeout");
  };
  await until(() =>
    frames.some(
      (m) => m.type === "output" && m.reset && m.data.includes("READY"),
    ),
  );
  const one = { type: "input", id: randomUUID(), data: "alpha" },
    two = { type: "input", id: randomUUID(), data: "beta" };
  for (const m of [one, two, one]) ws.send(JSON.stringify(m));
  await until(
    () =>
      frames.filter((m) => m.type === "ack").length === 3 &&
      frames
        .filter((m) => m.type === "output")
        .map((m) => m.data)
        .join("")
        .includes("beta"),
  );
  const transcript = frames
    .filter((m) => m.type === "output")
    .map((m) => m.data)
    .join("");
  assert.equal(transcript.match(/alpha/g).length, 1);
  const cursor = frames.filter((m) => m.type === "output").at(-1).cursor;
  ws.close();
  await new Promise((r) => ws.once("close", r));
  const again = await connect(cursor);
  await until(() => again.frames.some((m) => m.type === "output"));
  assert.equal(again.frames.find((m) => m.type === "output").reset, false);
  assert.equal(again.frames.find((m) => m.type === "output").data, "");
  await f.request(`/terminals/${s.id}/stop`, {});
  await until(() => again.frames.some((m) => m.type === "output" && m.exited));
});
test("unsigned live upgrades cannot attach to a terminal", async (t) => {
  const f = await setup(t);
  const ws = new WebSocket(
    f.base.replace("http:", "ws:") +
      "/terminals/12345678-1234-1234-1234-123456789abc/socket?cursor=-1",
  );
  const status = await new Promise((resolve) => {
    ws.once("unexpected-response", (_req, res) => {
      resolve(res.statusCode);
      res.resume();
      ws.terminate();
    });
    ws.on("error", () => {});
  });
  assert.equal(status, 403);
});

test("output window keeps streaming while previous render acknowledgements are delayed", async (t) => {
  const f = await setup(t),
    p = (await f.request("/projects", { name: "slow ack" })).data;
  const s = (await f.request("/sessions", { project: p.id, name: "window" }))
    .data;
  await f.request(`/sessions/${s.id}/start`, {});
  await f.until(`/terminals/${s.id}/output`, (o) => o.data?.includes("READY"));
  const path = `/terminals/${s.id}/socket?cursor=-1`,
    stamp = String(Date.now()),
    nonce = randomBytes(32).toString("hex");
  const ws = new WebSocket(f.base.replace("http:", "ws:") + path, {
    headers: {
      "X-Claude-Time": stamp,
      "X-Claude-Nonce": nonce,
      "X-Claude-Signature": signature(f.key, "GET", path, stamp, nonce, ""),
    },
  });
  const frames = [];
  ws.on("message", (raw) => frames.push(JSON.parse(raw)));
  ws.on("error", () => {});
  t.after(() => ws.terminate());
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  for (let i = 0; i < 100 && !frames.some((m) => m.type === "output"); i++)
    await wait(20);
  assert.ok(frames.some((m) => m.type === "output"));
  await f.request(`/terminals/${s.id}/input`, {
    id: randomUUID(),
    data: "second-frame",
  });
  for (
    let i = 0;
    i < 100 && !frames.some((m) => m.data?.includes("second-frame"));
    i++
  )
    await wait(20);
  assert.ok(
    frames.some((m) => m.data?.includes("second-frame")),
    "new output must not wait one network round-trip for the previous ACK",
  );
  const last = frames.filter((m) => m.type === "output").at(-1);
  ws.send(
    JSON.stringify({
      type: "output-ack",
      frame: last.frame,
      cursor: last.cursor,
    }),
  );
});

test("fragmented ANSI and Unicode output preserves deltas, resize snapshots and final output", async (t) => {
  let emit, exit;
  const f = await setup(t, {
    spawn: () => ({
      onData: (fn) => {
        emit = fn;
      },
      onExit: (fn) => {
        exit = fn;
      },
      pause() {},
      resume() {},
      resize() {},
      write() {},
      kill: () => exit({ exitCode: 0 }),
    }),
  });
  const p = (await f.request("/projects", { name: "fragmented output" })).data;
  const s = (await f.request("/sessions", { project: p.id, name: "ordering" }))
    .data;
  await f.request(`/sessions/${s.id}/start`, {});
  const path = `/terminals/${s.id}`;
  const text = Array.from(
    { length: 2000 },
      (_, i) => `\x1b[32mline-${i} 中文🙂\x1b[0m\r\n`,
  ).join("");
  for (let i = 0; i < text.length; i += 5) emit(text.slice(i, i + 5));
  const out = (await f.request(path + "/output?cursor=0")).data;
  assert.equal(out.reset, false);
  assert.equal(
    out.data,
    text,
    "deltas must retain every fragment exactly once and in order",
  );
  await f.request(path + "/resize", { cols: 90, rows: 35 });
  const snapshot = (await f.request(path + "/output?cursor=-1")).data;
  assert.equal(snapshot.cols, 90);
  assert.equal(snapshot.rows, 35);
  assert.match(snapshot.data, /line-1999 中文🙂/);
  emit("FINAL-中文");
  exit({ exitCode: 0 });
  const final = (await f.request(path + "/output?cursor=" + out.cursor)).data;
  assert.equal(final.data, "FINAL-中文");
  assert.equal(final.exited, true);
});
