import { configForLog } from "./config.js";
import { logger } from "./logger.js";

// Stub worker entrypoint (T12). graphile-worker + jobs land in a later task.
logger.info({ config: configForLog }, "config loaded");
logger.info("[worker] stub — no jobs queued yet");

// Keep the process alive so `just dev-worker` behaves like a service. Bun
// timers are 32-bit, so Number.MAX_SAFE_INTEGER would overflow and clamp to
// 1ms (busy loop) — use the largest valid interval instead.
setInterval(() => {}, 2 ** 31 - 1);
