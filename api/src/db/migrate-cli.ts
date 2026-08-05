import { pool } from "./client.js";
import { runMigrations } from "./migrate.js";

// Standalone CLI (`just db-migrate`): apply migrations and exit. Unlike the
// boot path in main.ts, this process owns the pool, so close it here.
await runMigrations();
await pool.end();
