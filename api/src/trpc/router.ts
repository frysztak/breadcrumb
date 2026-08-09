import { t } from "./init.js";
import { authRouter } from "./routers/auth.js";
import { eventsRouter } from "./routers/events.js";
import { foodsRouter } from "./routers/foods.js";
import { notificationsRouter } from "./routers/notifications.js";
import { unitsRouter } from "./units.js";
import { version } from "../version.js";

const healthRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, version })),
});

// Feature routers mount here. recipes/tags/collections/jobs/admin are empty
// stubs for now — each lands with its own issue (raz.10 admin, raz.11
// blobs, raz.13 jobs, ...). notifications is live (raz.14).
const recipesRouter = t.router({});
const tagsRouter = t.router({});
const collectionsRouter = t.router({});
const jobsRouter = t.router({});
const adminRouter = t.router({});

export const appRouter = t.router({
  health: healthRouter,
  units: unitsRouter,
  auth: authRouter,
  events: eventsRouter,
  recipes: recipesRouter,
  tags: tagsRouter,
  foods: foodsRouter,
  collections: collectionsRouter,
  jobs: jobsRouter,
  notifications: notificationsRouter,
  admin: adminRouter,
});

export type AppRouter = typeof appRouter;
