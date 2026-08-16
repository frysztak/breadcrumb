import {
  Logger,
  run,
  type LogFunctionFactory,
  type LogLevel,
} from "graphile-worker";

import { configForLog } from "./config.js";
import { pool } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { taskList } from "./jobs/index.js";
import { releaseStaleJobLocks } from "./jobs/stale-locks.js";
import "./jobs/tasks/index.js"; // registers the real task handlers
import { logger } from "./logger.js";

/**
 * graphile-worker → pino adapter. Its default logger writes raw
 * `[core] INFO: …` console lines outside our sink; routing through pino
 * gives one formatting story (pretty in dev, JSON in prod) and one level
 * filter (LOG_LEVEL). graphile levels are error/warning/info/debug; meta
 * is dropped, same as graphile's own console factory (messages already
 * embed job id, task, duration, and error text). Methods are .bind()'d:
 * pino's loggers rely on `this`.
 */
const sink: Record<LogLevel, (msg: string) => void> = {
  error: logger.error.bind(logger),
  warning: logger.warn.bind(logger),
  info: logger.info.bind(logger),
  debug: logger.debug.bind(logger),
};

const workerLogFactory: LogFunctionFactory = () => (level, message) => {
  sink[level](message);
};

const workerLogger = new Logger(workerLogFactory);

// Second entrypoint (breadcrumb-raz.12). Same boot sequence as the API —
// config, migrations (our tables AND graphile_worker.*) — then a
// graphile-worker runner over the shared pool.
//
// SIGTERM/SIGINT: graphile-worker installs its own graceful handlers
// (dist/main.js), which stop the pool, wait for in-flight jobs to finish,
// then re-raise the signal to terminate the process
// (process.kill(process.pid, signal)). That kill can land before the code
// after `runner.promise` resumes, so what follows is best-effort cleanup for
// the OTHER exit paths (run() rejection, runner crash) — on the signal path
// the OS reaps the process and any lingering pool connections.
//
//   docker stop   -> SIGTERM -> finish in-flight jobs -> exit
//   just dev-worker              (bun --watch restarts on code change)

logger.info({ config: configForLog }, "config loaded");

try {
  await runMigrations();

  // Recover locks orphaned by a previous worker that died mid-task
  // (breadcrumb-6x0): graphile-worker only releases on graceful shutdown.
  const released = await releaseStaleJobLocks(pool);
  if (released > 0) {
    logger.warn(
      { released },
      "released stale job locks orphaned by a dead worker",
    );
  }

  const runner = await run({
    pgPool: pool,
    concurrency: 5,
    pollInterval: 1000,
    taskList: taskList(),
    logger: workerLogger,
  });
  logger.info("worker started (concurrency 5, pollInterval 1000ms)");

  await runner.promise;
  logger.info("worker stopped");
} catch (err) {
  // Startup failure or runner crash: log it and exit non-zero so a process
  // supervisor (docker restart, systemd) can react.
  logger.error({ err }, "worker failed");
  process.exitCode = 1;
} finally {
  // graphile-worker never ends a caller-supplied pgPool; we own it. On the
  // SIGTERM path the process is usually already gone — harmless either way.
  await pool.end();
}
