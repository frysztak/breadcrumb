import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";

import cookie from "@fastify/cookie";
import proxy, { type FastifyHttpProxyOptions } from "@fastify/http-proxy";
import fastifyStatic from "@fastify/static";
import {
  fastifyTRPCPlugin,
  type FastifyTRPCPluginOptions,
} from "@trpc/server/adapters/fastify";
import Fastify, {
  LogController,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";

import { config, configForLog } from "./config.js";
import { createContext } from "./context.js";
import { runMigrations } from "./db/migrate.js";
import { pool } from "./db/client.js";
import { blobRoutes } from "./http/blobs.js";
import { shareRoutes } from "./http/share.js";
import { startListenBridge } from "./notifications/bus.js";
import { cleanupExpiredSessions } from "./domain/auth/sessions.js";
import { logger } from "./logger.js";
import { blobStore } from "./storage/index.js";
import { appRouter } from "./trpc/router.js";
// Registers every task's payload schema + handler with the jobs registry so
// tRPC procedures can call enqueue(tx, "imports.extract", …) at runtime.
// The API never executes handlers (the worker does); registration here is
// just the schema lookup enqueue() needs.
import "./jobs/tasks/index.js";

logger.info({ config: configForLog }, "config loaded");

function rootCauseDetails(error: unknown): Record<string, unknown> | undefined {
  let current = error;
  while (current instanceof Error && current.cause instanceof Error) {
    current = current.cause;
  }
  if (!(current instanceof Error)) return undefined;
  return {
    ...Object.fromEntries(
      Object.entries(current).filter(([key]) => key !== "cause"),
    ),
    name: current.name,
    message: current.message,
  };
}

await runMigrations();

// First-run bootstrap admin (raz.10): creates the instance's first admin
// from BOOTSTRAP_ADMIN_EMAIL/PASSWORD when the users table is empty, or logs
// a loud warning telling the operator to run `just create-admin`.
const { ensureBootstrapAdmin } = await import("./domain/auth/bootstrap.js");
await ensureBootstrapAdmin();

// Live event receive side (raz.14): one dedicated LISTEN connection (not
// from the pool) that fans worker-emitted events out to SSE subscribers.
// Started after migrations so the channel exists once the API serves.
const eventBridge = await startListenBridge();

// Session hygiene (raz.9 #6): delete expired sessions at boot, then daily.
// .unref() so the timer never keeps the process alive on its own.
const sweepExpiredSessions = async () => {
  try {
    const deleted = await cleanupExpiredSessions();
    if (deleted > 0) logger.info({ deleted }, "expired sessions cleaned");
  } catch (err) {
    logger.error({ err }, "session cleanup failed");
  }
};
await sweepExpiredSessions();
const sessionSweepInterval = setInterval(
  sweepExpiredSessions,
  24 * 60 * 60 * 1000,
);
sessionSweepInterval.unref();

const isDev = config.NODE_ENV !== "production";

// api/src/main.ts and api/dist/main.js are both one level under api/, so
// import.meta.dirname/.. is the package root in dev and after tsc build.
const pkgRoot = path.resolve(import.meta.dirname, "..");
const webDist = path.resolve(pkgRoot, config.WEB_DIST);

const app = Fastify({
  // Share the module-level pino instance so API logs and Fastify's request
  // logs go through the same sink and formatter.
  loggerInstance: logger,
  genReqId: () => randomUUID(),
  // Dev: everything non-API proxies to Vite (T11), so Fastify's per-request
  // logs would flood the terminal with one long line per page asset / HMR
  // event. Suppress the built-in lines via LogController (FSTDEP023: the
  // top-level disableRequestLogging option is deprecated, removed in
  // fastify@6) and re-add a one-line summary for API traffic only (the
  // onResponse hook below); web traffic is visible in Vite's output.
  // Prod keeps full built-in request logging.
  logController: new LogController({
    disableRequestLogging: isDev ? () => true : false,
  }),
});

if (isDev) {
  app.addHook("onResponse", async (req, reply) => {
    if (req.url.startsWith("/api/") || req.url.startsWith("/trpc/")) {
      req.log.info(
        { statusCode: reply.statusCode, ms: reply.elapsedTime },
        `${req.method} ${req.url}`,
      );
    }
  });
}

await app.register(cookie);

const trpcOptions = {
  router: appRouter,
  createContext,
  onError({ error, path, type, req }) {
    // Pino's error serializer follows `cause`, so this records the original
    // PostgreSQL/Drizzle error as well as the tRPC wrapper.
    req.log.error(
      {
        err: error,
        rootCause: rootCauseDetails(error),
        trpcPath: path,
        trpcType: type,
      },
      "tRPC request failed",
    );
  },
} satisfies FastifyTRPCPluginOptions<typeof appRouter>["trpcOptions"];

await app.register(fastifyTRPCPlugin, {
  prefix: "/trpc",
  trpcOptions,
});

// Blob routes (raz.11): multipart upload + authorised blob/thumb serving.
// The plugin registers @fastify/multipart in its own scope with the 25 MB
// per-file limit, so the whole app is not constrained.
await app.register(blobRoutes, { store: await blobStore });

// PWA share target (2dn.15): POST /share (multipart) — files, url or text —
// creates an import job and 303s to /share/ack. Registered before the dev
// proxy so the static route wins over the catch-all in every mode.
await app.register(shareRoutes, { store: await blobStore });

if (isDev) {
  // Dev serving (T11): everything that is not API traffic proxies to Vite
  // (http://localhost:5173). /trpc/* is matched by the tRPC routes above —
  // Fastify's radix router prefers the more specific path — and /api/* is
  // explicitly short-circuited so a missing API route 404s instead of
  // returning Vite's index.html.
  // @fastify/reply-from's default undici transport breaks under Bun with
  // undici 7 (Agent.request was removed); node:http is fine for a dev proxy.
  // The `undici: false` flag is typed as undici options upstream, hence the
  // explicit cast to the plugin options.
  const proxyOpts = {
    upstream: config.WEB_DEV_URL,
    undici: false as const,
    websocket: true,
    // reply-from logs "fetching from remote server"/"response received"
    // per proxied request — every font/image/HMR request in dev, i.e. pure
    // noise on a shared pino stream. The proxy hop is implied by the reqId;
    // fastify's own request logs still show the inbound request.
    disableRequestLogging: true,
    preHandler: (
      req: FastifyRequest,
      reply: FastifyReply,
      done: () => void,
    ) => {
      if (req.url.startsWith("/api/") || req.url.startsWith("/trpc/")) {
        reply.code(404).send({ error: "Not Found" });
        return;
      }
      done();
    },
  } as FastifyHttpProxyOptions & { undici: false };
  await app.register(proxy, proxyOpts);
} else {
  // Prod serving (T11): static web/dist with SPA fallback to index.html.
  // Guard the registration: no web build yet means no root dir and no
  // sendFile decorator — the not-found handler below must not call it.
  let staticRegistered = false;
  if (existsSync(webDist)) {
    await app.register(fastifyStatic, { root: webDist, wildcard: false });
    staticRegistered = true;
  } else {
    logger.warn(
      { webDist },
      "web/dist not found — API-only mode (run `just build` to serve the web app)",
    );
  }
  app.setNotFoundHandler((req, reply) => {
    const isApiPath =
      req.url.startsWith("/api/") || req.url.startsWith("/trpc/");
    if (req.method === "GET" && !isApiPath) {
      if (!staticRegistered) {
        // API-only mode: no web build to fall back to. Reply plainly instead
        // of calling the sendFile decorator that was never registered.
        return reply
          .code(404)
          .type("text/plain")
          .send("breadcrumb API (no web build served)");
      }
      return reply.sendFile("index.html");
    }
    return reply.code(404).send({ error: "Not Found" });
  });
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "shutting down");
  try {
    await app.close();
  } finally {
    await eventBridge.stop();
    await pool.end();
  }
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

try {
  await app.listen({ port: config.PORT, host: config.HOST });
} catch (err) {
  logger.error({ err }, "failed to start api");
  await pool.end();
  process.exit(1);
}
