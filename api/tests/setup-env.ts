/**
 * Test-environment shims — runs in EVERY vitest worker (setupFiles in
 * vitest.config.ts) AND the main-process globalSetup, before testcontainers
 * boots a container.
 *
 * testcontainers calls os.userInfo().uid purely to NAME a reaper lock file
 * (build/reaper/reaper.js). On hosts where the current user has no resolvable
 * entry in /etc/passwd — restricted sandboxes, some minimal CI containers —
 * the getpwuid syscall throws ENOENT/EACCES and every container-based test
 * dies before the first test runs. uid only feeds a lock-file name, so a
 * fallback is safe; real credentials are still used whenever passwd is
 * readable (the try path always wins on normal machines).
 */
// Default import = the mutable CJS exports object (an ESM `import * as`
// namespace would be immutable — the patch would throw "Cannot redefine
// property").
import os from "node:os";

const realUserInfo = os.userInfo;
os.userInfo = ((options?: { encoding: BufferEncoding }) => {
  try {
    return realUserInfo(options);
  } catch {
    // process.getuid/getgid are syscalls, not passwd lookups — they still
    // work where /etc/passwd is unreadable.
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const gid = typeof process.getgid === "function" ? process.getgid() : 0;
    return {
      uid,
      gid,
      username: "sandbox",
      homedir: os.homedir(),
      shell: null,
    };
  }
}) as typeof os.userInfo;
