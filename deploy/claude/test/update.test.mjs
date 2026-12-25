import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateOnce } from "../update.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "cli-update-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const current = join(dir, "claude"),
    previous = join(dir, "previous");
  const install = (folder, version) => {
    const path = join(folder, "binary");
    writeFileSync(
      path,
      `#!/bin/sh
echo "${version} (Claude Code)"
if [ "$1" = wait ]; then read line; echo "${version} $line"; fi
`,
      { mode: 0o755 },
    );
    return path;
  };
  symlinkSync(install(dir, "2.1.9"), current);
  // The container test suite keeps /tmp noexec. Use sh for the script fixture.
  const read = (file = current) =>
    execFileSync("/bin/sh", [file, "--version"], { encoding: "utf8" })
      .trim()
      .split(" ")[0];
  const update = (version, opts = {}) =>
    updateOnce({
      dir,
      latest: async () => version,
      readVersion: read,
      install,
      verify: (path) => assert.equal(read(path), version),
      ...opts,
    });
  return { dir, current, previous, install, read, update };
}

test("atomic switch keeps a running CLI alive, including across the bootstrap symlink", async (t) => {
  const f = fixture(t);
  const old = spawn("/bin/sh", [f.current, "wait"]);
  t.after(() => old.kill());
  const done = once(old, "close");
  const [ready] = await once(old.stdout, "data");
  assert.match(ready.toString(), /2\.1\.9/);
  await f.update("2.1.10", { verify: () => assert.equal(f.read(), "2.1.9") });
  assert.equal(f.read(), "2.1.10");
  assert.equal(f.read(f.previous), "2.1.9");
  const answer = once(old.stdout, "data");
  old.stdin.end("continued\n");
  assert.equal((await answer)[0].toString().trim(), "2.1.9 continued");
  assert.equal((await done)[0], 0);
  await f.update("2.2.0");
  assert.equal(f.read(), "2.2.0");
  assert.equal(f.read(f.previous), "2.1.10");
});

test("no reinstall, downgrade, prerelease, invalid metadata or leftover staging", async (t) => {
  const f = fixture(t);
  mkdirSync(join(f.dir, ".staging"));
  for (const v of ["2.1.9", "2.1.8", "2.0.10", "1.99.99"])
    assert.equal((await f.update(v, { install: assert.fail })).active, "2.1.9");
  for (const v of [null, {}, "2.1.10-beta", "2.1.10\n", "file:./bad"])
    await assert.rejects(f.update(v), /Invalid Claude Code release/);
  assert.equal(f.read(), "2.1.9");
  assert.ok(!existsSync(f.previous));
  assert.ok(!existsSync(join(f.dir, ".staging")));
});

test("registry, download, version and policy failures preserve both good releases", async (t) => {
  const f = fixture(t);
  await f.update("2.1.10");
  const fail = () => {
    throw new Error("simulated failure");
  };
  for (const opts of [
    { latest: fail },
    { install: fail },
    { install: (stage) => f.install(stage, "2.1.12") },
    { verify: fail },
  ]) {
    await assert.rejects(
      f.update("2.1.11", opts),
      /simulated failure|Unexpected CLI version/,
    );
    assert.equal(f.read(), "2.1.10");
    assert.equal(f.read(f.previous), "2.1.9");
    assert.ok(!existsSync(join(f.dir, ".staging")));
  }
});
