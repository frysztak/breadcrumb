import { GenericContainer } from "testcontainers";

// Sandbox/passwd-less-host shim (os.userInfo fallback) — the MAIN process
// also boots a container here, so the patch must land before getReaper runs.
import "./setup-env.js";

// Testcontainers reaper warmup (testcontainers cleanup fix).
//
// WHY: every vitest fork worker calls testcontainers' getReaper() at boot.
// When no reaper exists yet, the workers serialize on a file lock and the
// FIRST one creates the Ryuk container — which takes 1-4s to become ready.
// Workers that exhaust the hardcoded 4s socket-connect retry throw
// "Failed to connect to Reaper": the file fails to boot (flaky), and when a
// run dies mid-way the abandoned containers are never reaped (they linger
// running for hours — the exited-but-present stack this file fixes).
//
// FIX: boot one throwaway container HERE, in the main process, BEFORE any
// worker starts. That creates the shared Ryuk container with its socket
// already listening; every worker then finds and reuses it instantly
// (findReaperContainers -> useExistingReaper), so there is no creation race.
// The main process holds the reaper socket open for the whole run, so Ryuk
// does not reap mid-run; when the process exits the last connection closes
// and Ryuk removes whatever an interrupted run's afterAll missed.
//
// The warm container uses the same local image as the tests (no pull), and
// is stopped+removed by start()'s autoRemove — its only job is creating the
// reaper. Cost: one ~2s container boot per test run.
export default async function (): Promise<void> {
  const warm = await new GenericContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();
  await warm.stop();
}
