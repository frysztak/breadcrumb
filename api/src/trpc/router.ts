import { t } from "./init.js";
import { adminRouter } from "./routers/admin.js";
import { authRouter } from "./routers/auth.js";
import { captureRouter } from "./routers/capture.js";
import { collectionsRouter } from "./routers/collections.js";
import { eventsRouter } from "./routers/events.js";
import { foodsRouter } from "./routers/foods.js";
import { jobsRouter } from "./routers/jobs.js";
import { notificationsRouter } from "./routers/notifications.js";
import { recipesRouter } from "./routers/recipes.js";
import { settingsRouter } from "./routers/settings.js";
import { tagsRouter } from "./routers/tags.js";
import { tokensRouter } from "./routers/tokens.js";
import { unitsRouter } from "./units.js";
import { version } from "../version.js";

const healthRouter = t.router({
  ping: t.procedure.query(() => ({ ok: true, version })),
});

// Feature routers mount here. tags.list/rename/delete + per-user manual
// collections (raz.17) are live; tag creation remains part of a recipe
// write. jobs (raz.13), capture (raz.2dn.1), admin + tokens (raz.10), recipes
// (raz.16), and notifications (raz.14) are live.

export const appRouter = t.router({
  health: healthRouter,
  units: unitsRouter,
  auth: authRouter,
  capture: captureRouter,
  events: eventsRouter,
  recipes: recipesRouter,
  tags: tagsRouter,
  foods: foodsRouter,
  collections: collectionsRouter,
  jobs: jobsRouter,
  notifications: notificationsRouter,
  settings: settingsRouter,
  admin: adminRouter,
  tokens: tokensRouter,
});

export type AppRouter = typeof appRouter;
