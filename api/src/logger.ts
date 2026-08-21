import pino from "pino";

const isDev = process.env.NODE_ENV !== "production";

/**
 * Single pino instance shared by the API, its job runner, and Fastify (via
 * loggerInstance). Dev renders one short colored line per event through
 * pino-pretty (already a devDependency); prod keeps raw JSON for log
 * shippers. Override the level with LOG_LEVEL (e.g. "warn" to go quiet).
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  ...(isDev
    ? {
        transport: {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        },
      }
    : {}),
});
