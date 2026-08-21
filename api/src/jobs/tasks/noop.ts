import { z } from "zod";

import { logger } from "../../logger.js";
import { defineTask } from "../index.js";

/**
 * The first real task (breadcrumb-raz.12 smoke test). Does nothing but log —
 * proves the API's job runner boots, picks up a job, and runs a handler end to end.
 * Drive it with `just enqueue-noop`.
 */
export const noopTask = defineTask({
  name: "noop",
  schema: z.object({ hello: z.string().optional() }),
  run: async ({ payload, jobId }) => {
    logger.info({ jobId, payload }, "noop task executed");
  },
});
