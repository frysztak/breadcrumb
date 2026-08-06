import { t } from "./init.js";
import { unitsRouter } from "./units.js";
import { version } from "../version.js";

const healthRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, version })),
});

// Feature routers mount here. auth/recipes/tags/foods/collections/jobs/
// notifications/admin are empty stubs for now — each lands with its own issue
// (raz.9 auth, raz.10 admin, raz.11 blobs, raz.13 jobs, ...).
const authRouter = t.router({});
const recipesRouter = t.router({});
const tagsRouter = t.router({});
const foodsRouter = t.router({});
const collectionsRouter = t.router({});
const jobsRouter = t.router({});
const notificationsRouter = t.router({});
const adminRouter = t.router({});

export const appRouter = t.router({
  health: healthRouter,
  units: unitsRouter,
  auth: authRouter,
  recipes: recipesRouter,
  tags: tagsRouter,
  foods: foodsRouter,
  collections: collectionsRouter,
  jobs: jobsRouter,
  notifications: notificationsRouter,
  admin: adminRouter,
});

export type AppRouter = typeof appRouter;
