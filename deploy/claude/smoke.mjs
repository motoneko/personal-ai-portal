import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { childEnvironment } from "./server.mjs";
const executable = process.argv[2] || "claude";
const env = childEnvironment(process.env.HOME || "/home/claude");
const help = execFileSync(
  executable,
  ["--dangerously-skip-permissions", "--help"],
  {
    env,
    timeout: 20000,
    encoding: "utf8",
  },
);
assert.match(help, /--dangerously-skip-permissions/);
let result;
try {
  execFileSync(executable, ["auth", "status", "--json"], {
    env,
    timeout: 20000,
    encoding: "utf8",
  });
} catch (e) {
  assert.equal(e.status, 1);
  result = JSON.parse(e.stdout);
}
assert.equal(result.loggedIn, false);
assert.equal(result.authMethod, "none");
assert.deepEqual(result.allowedProviders, ["anthropic"]);
assert.equal(result.forcedLoginMethod, "claudeai");
let rc;
try {
  execFileSync(executable, ["remote-control"], {
    env,
    timeout: 20000,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (e) {
  rc = String(e.stdout) + String(e.stderr);
  assert.ok(e.status !== 0);
}
assert.match(rc, /disabled|disableRemoteControl|policy|not available/i);
console.log(
  "Official CLI: unauthenticated state, direct provider policy, bypass launch flag and disabled remote control verified",
);
