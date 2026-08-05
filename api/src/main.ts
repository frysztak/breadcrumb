import http from "node:http";

import { config, configForLog } from "./config.js";
import { logger } from "./logger.js";
import { runMigrations } from "./db/migrate.js";

logger.info({ config: configForLog }, "config loaded");

await runMigrations();

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("breadcrumb api\n");
});

server.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, "api listening");
});
