import { t } from "./init.js";
import { adminRouter } from "./routers/admin.js";
import { authRouter } from "./routers/auth.js";
import { eventsRouter } from "./routers/events.js";
import { foodsRouter } from "./routers/foods.js";
import { jobsRouter } from "./routers/jobs.js";
import { notificationsRouter } from "./routers/notifications.js";
import { tokensRouter } from "./routers/tokens.js";
import { unitsRouter } from "./units.js";
import { version } from "../version.js";

const healthRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, version })),
});

// Feature routers mount here. recipes/tags/collections are empty stubs for
// now — each lands with its own issue (raz.11 blobs, ...). jobs is live
// (raz.13), notifications (raz.14), admin + tokens are live (raz.10).
const recipesRouter = t.router({});
const tagsRouter = t.router({});
const collectionsRouter = t.router({});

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
  tokens: tokensRouter,
});

export type AppRouter = typeof appRouter;
