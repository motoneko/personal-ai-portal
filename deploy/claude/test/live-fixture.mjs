import { createRuntime } from "../server.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import pty from "node-pty";
mkdirSync("/tmp/live-test", { recursive: true });
writeFileSync(
  "/tmp/live-test/cli.py",
  `import os,sys,tty\nprint('LIVE READY',flush=True)\ntty.setraw(0)\nwhile True:\n data=os.read(0,4096)\n os.write(1,data)\n`,
);
const runtime = createRuntime({
  key: "live-browser-fixture-key-0000000000000000",
  state: "/tmp/live-test/state",
  home: "/tmp/live-test/home",
  workspace: "/tmp/live-test/workspaces",
  executable: "/tmp/live-test/cli.py",
  spawn: (exe, args, opts) =>
    pty.spawn("/usr/bin/python3", [exe, ...args], opts),
  execStatus: async () => ({
    stdout: JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }),
  }),
});
runtime.server.listen(8091, "0.0.0.0");
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => runtime.close().then(() => process.exit(0)));
