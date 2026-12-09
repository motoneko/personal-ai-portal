import { attachSockets } from "./socket.mjs";
import http from "node:http";
import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomUUID,
} from "node:crypto";
import {
  mkdirSync,
  realpathSync,
  readdirSync,
  existsSync,
  chmodSync,
} from "node:fs";
import { resolve, join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import pty from "node-pty";
import headless from "@xterm/headless";
import serializer from "@xterm/addon-serialize";
import { pathToFileURL } from "node:url";

const exec = promisify(execFile),
  uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const problem = (status, message) =>
  Object.assign(new Error(message), { status });
export function childEnvironment(home) {
  // Never inherit the portal key, local proxy, API credentials, or shell hooks.
  return {
    HOME: home,
    PATH: "/usr/local/bin:/usr/bin:/bin",
    TERM: "xterm-256color",
    LANG: "C.UTF-8",
    COLORTERM: "truecolor",
    SHELL: "/bin/bash",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    BROWSER: "/usr/bin/true",
  };
}
export function signature(key, method, target, stamp, nonce, body) {
  return createHmac("sha256", key)
    .update(
      `${stamp}\n${nonce}\n${method}\n${target}\n${createHash("sha256").update(body).digest("hex")}`,
    )
    .digest("hex");
}
export function createRuntime({
  state = "/state",
  home = "/home/claude",
  workspace = "/workspaces",
  key,
  executable = "/usr/local/bin/claude",
  spawn = pty.spawn,
  execStatus = exec,
} = {}) {
  if (!key || key.length < 32)
    throw new Error("CLAUDE_GATEWAY_KEY must be configured");
  for (const dir of [state, home, workspace]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  workspace = realpathSync(workspace);
  const db = new DatabaseSync(join(state, "sessions.sqlite"));
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,project TEXT NOT NULL REFERENCES projects(id),name TEXT NOT NULL,archived INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);`);
  let active = null,
    starting = false,
    auth = { loggedIn: false, method: "unknown" },
    authAt = 0,
    authPending;
  const nonces = new Map(),
    terminals = new Map();
  const safeName = (value) => {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 100 ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw problem(400, "名称应为 1–100 个可见字符");
    return value.trim();
  };
  function project(id) {
    if (!uuid.test(id || "")) throw problem(400, "项目无效");
    const row = db.prepare("SELECT * FROM projects WHERE id=?").get(id);
    if (!row) throw problem(404, "项目不存在");
    const dir = join(workspace, id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (realpathSync(dir) !== dir) throw problem(400, "项目目录不能是符号链接");
    return { ...row, dir };
  }
  function session(id) {
    if (!uuid.test(id || "")) throw problem(400, "会话无效");
    const row = db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
    if (!row) throw problem(404, "会话不存在");
    return row;
  }
  async function authStatus(force = false) {
    if (active || (!force && Date.now() - authAt < 60000)) return auth;
    if (authPending) return authPending;
    authPending = (async () => {
      let out;
      try {
        out = await execStatus(executable, ["auth", "status", "--json"], {
          env: childEnvironment(home),
          cwd: home,
          timeout: 15000,
          maxBuffer: 32768,
        });
      } catch (e) {
        if (e.code === 1 && e.stdout) out = e;
        else throw problem(503, "Claude 登录状态暂时无法读取");
      }
      let data;
      try {
        data = JSON.parse(out.stdout);
      } catch {
        throw problem(503, "Claude 登录状态无效");
      }
      auth = {
        loggedIn: data.loggedIn === true && data.authMethod === "claude.ai",
        method: data.authMethod || "none",
      };
      authAt = Date.now();
      return auth;
    })().finally(() => {
      authPending = null;
    });
    return authPending;
  }
  function hasTranscript(id) {
    const root = join(home, ".claude", "projects");
    if (!existsSync(root)) return false;
    return readdirSync(root, { withFileTypes: true }).some(
      (d) => d.isDirectory() && existsSync(join(root, d.name, id + ".jsonl")),
    );
  }
  function stop(t) {
    if (!t || t.exited) return;
    // node-pty creates a dedicated Unix process group; terminate tools as well.
    try {
      process.kill(-t.proc.pid, "SIGTERM");
    } catch {
      t.proc.kill();
    }
    t.killTimer = setTimeout(() => {
      try {
        process.kill(-t.proc.pid, "SIGKILL");
      } catch {}
    }, 2000);
    t.killTimer.unref();
  }
  function start(id, args, cwd, kind) {
    if (active) throw problem(409, "已有运行中的终端，请先结束当前终端");
    for (const [old, t] of terminals) {
      if (t.exited) {
        t.screen.dispose();
        terminals.delete(old);
      }
    }
    const screen = new headless.Terminal({
      cols: 100,
      rows: 30,
      scrollback: 1500,
      allowProposedApi: true,
    });
    const serialize = new serializer.SerializeAddon();
    screen.loadAddon(serialize);
    const proc = spawn(executable, args, {
      name: "xterm-256color",
      cols: 100,
      rows: 30,
      cwd,
      env: childEnvironment(home),
    });
    const t = {
      id,
      kind,
      proc,
      screen,
      serialize,
      cursor: 0,
      chunks: [],
      bytes: 0,
      exited: false,
      cols: 100,
      rows: 30,
      writes: new Map(),
      pendingBytes: 0,
      outputBatch: null,
      listeners: new Set(),
      queue: Promise.resolve(),
    };
    terminals.set(id, t);
    active = t;
    proc.onData((data) => {
      const bytes = Buffer.byteLength(data);
      t.pendingBytes += bytes;
      if (t.pendingBytes > 262144) proc.pause();
      // PTYs often emit many tiny fragments during a redraw. Combine fragments
      // waiting behind a screen write into bounded batches, preserving ANSI and
      // Unicode order without one asynchronous parser cycle per fragment.
      if (t.outputBatch && t.outputBatch.bytes + bytes <= 65536) {
        t.outputBatch.parts.push(data);
        t.outputBatch.bytes += bytes;
        return;
      }
      const batch = { parts: [data], bytes, data: "" };
      t.outputBatch = batch;
      // Feed xterm in order before acknowledging a cursor/snapshot.
      t.queue = t.queue
        .then(() => {
          if (t.outputBatch === batch) t.outputBatch = null;
          batch.data = batch.parts.join("");
          batch.parts = [];
          return new Promise((done) => screen.write(batch.data, done));
        })
        .then(() => {
          t.pendingBytes -= batch.bytes;
          if (t.pendingBytes < 131072 && !t.exited) proc.resume();
          const chunk = { seq: ++t.cursor, data: batch.data };
          t.chunks.push(chunk);
          // Fragment byte counts can differ from the joined string when a
          // surrogate pair straddles fragments. Track retained data exactly.
          t.bytes += Buffer.byteLength(batch.data);
          while (t.bytes > 512 * 1024 && t.chunks.length > 1)
            t.bytes -= Buffer.byteLength(t.chunks.shift().data);
          for (const notify of t.listeners) notify();
        });
    });
    proc.onExit(({ exitCode }) => {
      t.exited = true;
      t.exitCode = exitCode;
      if (active === t) active = null;
      clearTimeout(t.authTimer);
      authAt = 0;
      if (kind === "session")
        db.prepare("UPDATE sessions SET updated=? WHERE id=?").run(
          Date.now(),
          id,
        );
      t.queue.then(() => {
        for (const notify of t.listeners) notify();
      });
      // Login output (OAuth URL/code) is never retained after completion.
      if (kind === "login")
        t.queue.then(() => {
          t.chunks = [];
          t.bytes = 0;
          screen.reset();
        });
    });
    if (kind === "login") {
      t.authTimer = setTimeout(() => stop(t), 15 * 60 * 1000);
      t.authTimer.unref();
    }
    return { id, kind };
  }
  async function route(method, url, b) {
    const p = url.pathname;
    if (method === "GET" && p === "/status")
      return {
        auth: await authStatus(),
        active: active ? { id: active.id, kind: active.kind } : null,
      };
    if (method === "POST" && p === "/auth/refresh")
      return { auth: await authStatus(true) };
    if (method === "POST" && p === "/auth/login") {
      if (starting || active)
        throw problem(409, "请先结束当前终端，再开始登录");
      return start(
        randomUUID(),
        ["auth", "login", "--claudeai"],
        home,
        "login",
      );
    }
    if (method === "POST" && p === "/auth/logout") {
      if (active || starting) throw problem(409, "请先结束当前终端");
      starting = true;
      try {
        await execStatus(executable, ["auth", "logout"], {
          env: childEnvironment(home),
          cwd: home,
          timeout: 15000,
          maxBuffer: 32768,
        });
        authAt = 0;
        return { ok: true };
      } finally {
        starting = false;
      }
    }
    if (method === "GET" && p === "/projects")
      return {
        projects: db
          .prepare("SELECT * FROM projects ORDER BY updated DESC,id")
          .all(),
      };
    if (method === "POST" && p === "/projects") {
      if (db.prepare("SELECT count(*) AS n FROM projects").get().n >= 100)
        throw problem(409, "项目数量已达上限");
      const id = randomUUID();
      db.prepare("INSERT INTO projects VALUES(?,?,?)").run(
        id,
        safeName(b.name),
        Date.now(),
      );
      return project(id);
    }
    if (method === "GET" && p === "/sessions") {
      project(url.searchParams.get("project"));
      const offset = Number(url.searchParams.get("offset") || 0);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10000)
        throw problem(400, "分页无效");
      const rows = db
        .prepare(
          "SELECT * FROM sessions WHERE project=? AND archived=? ORDER BY updated DESC,id LIMIT 6 OFFSET ?",
        )
        .all(
          url.searchParams.get("project"),
          url.searchParams.get("archived") === "1" ? 1 : 0,
          offset,
        );
      return { sessions: rows.slice(0, 5), more: rows.length > 5 };
    }
    if (method === "POST" && p === "/sessions") {
      const pr = project(b.project),
        id = randomUUID();
      db.prepare(
        "INSERT INTO sessions(id,project,name,updated) VALUES(?,?,?,?)",
      ).run(id, pr.id, safeName(b.name), Date.now());
      db.prepare("UPDATE projects SET updated=? WHERE id=?").run(
        Date.now(),
        pr.id,
      );
      return session(id);
    }
    const match = p.match(/^\/sessions\/([a-f0-9-]+)\/(start|rename|archive)$/);
    if (match && method === "POST") {
      const s = session(match[1]);
      if (match[2] === "rename") {
        db.prepare("UPDATE sessions SET name=? WHERE id=?").run(
          safeName(b.name),
          s.id,
        );
        return { ok: true };
      }
      if (match[2] === "archive") {
        if (active?.id === s.id) throw problem(409, "请先结束此会话");
        db.prepare("UPDATE sessions SET archived=? WHERE id=?").run(
          b.archived === false ? 0 : 1,
          s.id,
        );
        return { ok: true };
      }
      if (active?.id === s.id) return { id: s.id, kind: "session" };
      if (starting || active)
        throw problem(409, "已有运行中的终端，请先结束当前终端");
      if (s.archived) throw problem(409, "请先恢复归档会话");
      starting = true;
      try {
        if (!(await authStatus()).loggedIn)
          throw problem(409, "请先登录 Claude 官方账号");
        const pr = project(s.project);
        db.prepare("UPDATE sessions SET updated=? WHERE id=?").run(
          Date.now(),
          s.id,
        );
        return start(
          s.id,
          [
            "--dangerously-skip-permissions",
            ...(hasTranscript(s.id)
              ? ["--resume", s.id]
              : ["--session-id", s.id]),
          ],
          pr.dir,
          "session",
        );
      } finally {
        starting = false;
      }
    }
    const terminal = p.match(
      /^\/terminals\/([a-f0-9-]+)\/(output|input|resize|stop)$/,
    );
    if (terminal) {
      const t = terminals.get(terminal[1]);
      if (!t) throw problem(404, "终端已结束或服务已重启，请重新打开会话");
      if (method === "GET" && terminal[2] === "output") {
        await t.queue;
        const cursor = Number(url.searchParams.get("cursor") ?? -1);
        if (!Number.isSafeInteger(cursor) || cursor < -1)
          throw problem(400, "游标无效");
        const reset =
          cursor < (t.chunks[0]?.seq ?? t.cursor + 1) - 1 ||
          cursor > t.cursor ||
          cursor === -1;
        return {
          cursor: t.cursor,
          reset,
          data: reset
            ? t.serialize.serialize()
            : t.chunks
                .filter((c) => c.seq > cursor)
                .map((c) => c.data)
                .join(""),
          cols: t.cols,
          rows: t.rows,
          exited: t.exited,
          exitCode: t.exitCode,
        };
      }
      if (method === "POST" && terminal[2] === "stop") {
        stop(t);
        return { ok: true };
      }
      if (t.exited) throw problem(409, "终端已结束，请重新打开会话");
      if (method === "POST" && terminal[2] === "resize") {
        if (
          !Number.isInteger(b.cols) ||
          b.cols < 20 ||
          b.cols > 300 ||
          !Number.isInteger(b.rows) ||
          b.rows < 5 ||
          b.rows > 100
        )
          throw problem(400, "终端尺寸无效");
        await t.queue;
        t.cols = b.cols;
        t.rows = b.rows;
        t.screen.resize(b.cols, b.rows);
        t.proc.resize(b.cols, b.rows);
        return { ok: true };
      }
      if (method === "POST" && terminal[2] === "input") {
        if (
          typeof b.data !== "string" ||
          b.data.length > 32768 ||
          !uuid.test(b.id || "")
        )
          throw problem(400, "输入无效或过长");
        if (!t.writes.has(b.id)) {
          t.proc.write(b.data);
          t.writes.set(b.id, true);
          if (t.writes.size > 512)
            t.writes.delete(t.writes.keys().next().value);
        }
        return { ok: true };
      }
    }
    throw problem(404, "接口不存在");
  }
  function authenticate(req, body) {
    const stamp = req.headers["x-claude-time"],
      nonce = req.headers["x-claude-nonce"],
      sig = req.headers["x-claude-signature"];
    if (
      !/^\d{13}$/.test(stamp || "") ||
      Math.abs(Date.now() - Number(stamp)) > 30000 ||
      !/^[a-f0-9]{64}$/.test(nonce || "") ||
      !/^[a-f0-9]{64}$/.test(sig || "")
    )
      throw problem(403, "仅允许栖站访问");
    const expected = signature(key, req.method, req.url, stamp, nonce, body);
    if (!timingSafeEqual(Buffer.from(expected), Buffer.from(sig)))
      throw problem(403, "签名无效");
    for (const [n, ts] of nonces) if (ts < Date.now() - 30000) nonces.delete(n);
    if (nonces.has(nonce)) throw problem(403, "请求已使用");
    if (nonces.size > 10000) throw problem(429, "请求过多");
    nonces.set(nonce, Date.now());
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    try {
      if (req.url === "/health" && req.method === "GET") {
        res.end('{"ok":true}');
        return;
      }
      const buffers = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 65536) throw problem(413, "请求过大");
        buffers.push(chunk);
      }
      const body = Buffer.concat(buffers);
      authenticate(req, body);
      let b;
      try {
        b = body.length ? JSON.parse(body.toString("utf8")) : {};
      } catch {
        throw problem(400, "JSON 无效");
      }
      if (!b || Array.isArray(b) || typeof b !== "object")
        throw problem(400, "请求无效");
      const data = await route(
        req.method,
        new URL(req.url, "http://runtime"),
        b,
      );
      res.end(JSON.stringify(data));
    } catch (e) {
      res.statusCode = e.status || 500;
      res.end(
        JSON.stringify({ error: e.status ? e.message : "执行服务暂时不可用" }),
      );
    }
  });
  const closeSockets = attachSockets(server, {
    authenticate,
    terminals,
    route,
  });
  server.requestTimeout = 20000;
  server.headersTimeout = 10000;
  async function close() {
    closeSockets();
    if (active) stop(active);
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => setTimeout(resolve, 2100));
    for (const t of terminals.values()) t.screen.dispose();
    db.close();
  }
  return { server, close };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  process.umask(0o077);
  const runtime = createRuntime({ key: process.env.CLAUDE_GATEWAY_KEY });
  runtime.server.listen(8091, "0.0.0.0", () =>
    console.log(
      "Claude workspace ready; terminal input and output are not logged",
    ),
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => runtime.close().finally(() => process.exit(0)));
}
