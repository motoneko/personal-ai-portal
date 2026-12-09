import { createRuntime } from "../server.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import pty from "node-pty";
mkdirSync("/tmp/live-test", { recursive: true });
writeFileSync(
  "/tmp/live-test/cli.py",
  process.env.CLAUDE_TEST_REDRAW === "true"
    ? `import os,tty,threading,time
tty.setraw(0)
lock=threading.Lock()
def redraw():
 frame=0
 while True:
  frame+=1
  with lock:
   size=os.get_terminal_size(1)
   for row in range(3,min(29,size.lines)):
    os.write(1,('\x1b[%d;1H\x1b[36m%06d '%(row,frame)+'x'*min(85,max(1,size.columns-8))+'\x1b[0m').encode())
  time.sleep(1/30)
threading.Thread(target=redraw,daemon=True).start()
buffer=b''
while True:
 data=os.read(0,4096)
 buffer+=data
 with lock:os.write(1,b'\x1b[1;1H\x1b[0m'+buffer+b'\x1b[K')
`
    : `import os,sys,tty\nprint('LIVE READY',flush=True)\ntty.setraw(0)\nwhile True:\n data=os.read(0,4096)\n os.write(1,data)\n`,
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
