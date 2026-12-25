import { execFileSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const registry = "https://registry.npmjs.org";
const smoke = fileURLToPath(new URL("./smoke.mjs", import.meta.url));
const env = {
  HOME: "/tmp",
  PATH: "/usr/local/bin:/usr/bin:/bin",
  DISABLE_AUTOUPDATER: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

function run(command, args, timeout = 20000) {
  return execFileSync(command, args, {
    env,
    cwd: "/tmp",
    timeout,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function release(version) {
  if (
    typeof version !== "string" ||
    !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version)
  )
    throw new Error("Invalid Claude Code release");
  return version;
}

function versionOf(binary) {
  return release(run(binary, ["--version"]).split(/\s+/)[0]);
}

function newer(next, current) {
  const a = next.split(".").map(Number),
    b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

async function latestRelease() {
  const response = await fetch(
    registry + "/@anthropic-ai%2fclaude-code/latest",
    {
      signal: AbortSignal.timeout(30000),
      redirect: "error",
    },
  );
  if (!response.ok) throw new Error("Registry HTTP " + response.status);
  return (await response.json()).version;
}

function installRelease(stage, version) {
  // The official npm launcher links this native package in its postinstall.
  // Install only the matching Linux binary, without running npm scripts.
  const name = "@anthropic-ai/claude-code-linux-" + process.arch;
  run(
    "npm",
    [
      "install",
      "--prefix",
      stage,
      "--registry",
      registry,
      "--cache",
      join(stage, "cache"),
      "--fetch-retries=1",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      name + "@" + version,
    ],
    300000,
  );
  return join(stage, "node_modules", name, "claude");
}

export async function updateOnce({
  dir = "/opt/claude-cli",
  latest = latestRelease,
  readVersion = versionOf,
  install = installRelease,
  verify = (candidate) => run(process.execPath, [smoke, candidate], 80000),
} = {}) {
  const current = join(dir, "claude"),
    stage = join(dir, ".staging");
  // The service holds an exclusive flock, including during crash recovery.
  rmSync(stage, { recursive: true, force: true });
  const from = readVersion(current),
    to = release(await latest());
  if (!newer(to, from)) return { from, active: from };
  mkdirSync(stage, { mode: 0o700 });
  try {
    const candidate = install(stage, to);
    chmodSync(candidate, 0o555);
    if (readVersion(candidate) !== to) throw new Error("Unexpected CLI version");
    verify(candidate);
    // Same filesystem: running processes keep their open inode, new ones get
    // the verified binary. Keep exactly one rollback copy.
    const backup = join(stage, "previous");
    linkSync(current, backup);
    renameSync(backup, join(dir, "previous"));
    renameSync(candidate, current);
    return { from, active: to };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const once = process.argv.includes("--once");
  do {
    let retry = false;
    try {
      const { from, active } = await updateOnce();
      writeFileSync("/tmp/last-success", active);
      console.log(new Date().toISOString(), "Claude Code", from, "->", active);
    } catch (error) {
      // Do not print CLI output, npm logs, or the environment.
      console.error(
        new Date().toISOString(),
        "Claude update failed:",
        error.message.split("\n")[0],
      );
      retry = true;
    }
    if (once) {
      process.exitCode = retry ? 1 : 0;
      break;
    }
    await sleep((retry ? 5 : 30) * 60_000);
  } while (true);
}
