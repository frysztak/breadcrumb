import type { JobHelpers } from "graphile-worker";

import { db, type Db, type DbTx } from "../db/client.js";
import { advance } from "../domain/jobs/state.js";
import { AppError, type UserMessage } from "../errors.js";
import { logger } from "../logger.js";

/**
 * Job failure policy (TECH_DESIGN T6, breadcrumb-raz.12).
 *
 * Two outcomes, decided by error type:
 *
 *  - TransientError  — network, HTTP 429, HTTP 5xx. RETHROW so graphile-worker
 *    reschedules with exponential backoff (its own run_at += exp(attempts)
 *    seconds), capped at DEFAULT_MAX_ATTEMPTS.
 *  - PermanentError  — schema violation, unsupported input, missing model
 *    config. Catch, mark the owning import_job failed with a USER-READABLE
 *    last_error, and swallow the error so the queue does NOT retry. Product
 *    state lives in import_jobs (T6), not in the queue's internal tables.
 *
 * Transient failures also get a terminal state: when the last retry fails
 * (attempts == max_attempts), runImportStep records status 'failed' on the
 * import_job too — a queue job that stopped retrying must not leave its
 * import_job looking queued/running forever.
 *
 * Handlers are the only place a raw provider string could reach
 * last_error: the contract is that they wrap provider failures in one of
 * these two error types with a curated message, never throw the raw error.
 */

/** Cap for automatic retries. Per-job `maxAttempts` overrides this. */
export const DEFAULT_MAX_ATTEMPTS = 5;

/** Throw (or rethrow) when the failure is worth retrying with backoff. */
export class TransientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientError";
  }
}

/**
 * Throw when the failure is deterministic and retrying cannot help. The
 * message IS what the user sees in the import inbox (last_error), so it must
 * be written for a human, never copied from a provider.
 *
 * The structured half (raz.25): pass `opts.key`/`opts.params` when the
 * failure has a dedicated translation (the client renders the key in the
 * user's language). Without them the message falls back to the generic
 * permanent-failure key and `message` rides along as the log/fallback text.
 */
export class PermanentError extends Error {
  /** Structured user message when the handler supplied one; otherwise
   * undefined and userReadableMessage synthesises the generic key. */
  readonly userMessage?: UserMessage;

  constructor(
    message: string,
    opts?: { key?: string; params?: Record<string, string | number> },
  ) {
    super(message);
    this.name = "PermanentError";
    if (opts !== undefined) {
      this.userMessage = {
        key: opts.key ?? IMPORT_ERROR_KEYS.permanent,
        ...(opts.params !== undefined ? { params: opts.params } : {}),
        text: message,
      };
    }
  }
}

export type RetryDecision = "retry" | "fail-fast";

/**
 * Decides whether a thrown value should be retried. Unknown errors default to
 * "retry" — graphile-worker would retry them anyway, and a wrongly-retried
 * job costs less than one that silently dies.
 */
export function classifyRetry(err: unknown): RetryDecision {
  if (err instanceof TransientError) return "retry";
  if (err instanceof PermanentError) return "fail-fast";
  if (err instanceof AppError && err.appCode === "MODEL_NOT_CONFIGURED") {
    // Missing model config (raz.19) is deterministic: no amount of retrying
    // conjures a model into existence.
    return "fail-fast";
  }
  const status = httpStatus(err);
  if (status !== undefined && (status === 429 || status >= 500)) {
    return "retry";
  }
  if (status !== undefined) return "fail-fast";
  return "retry";
}

/**
 * Stable translation keys for import failures (breadcrumb-raz.25). The web
 * client owns the actual translations (locales/<lng>/inbox.json); last_error
 * stores key + params, never prose — the API never picks a display language.
 * Keys are i18next-qualified (namespace:key) so the client resolves them
 * verbatim.
 */
export const IMPORT_ERROR_KEYS = {
  /** Handler-curated detail (PermanentError without its own key). */
  permanent: "inbox:error.permanent",
  modelNotConfigured: "inbox:error.modelNotConfigured",
  exhausted: "inbox:error.exhausted",
  transient: "inbox:error.transient",
  busy: "inbox:error.busy",
  server: "inbox:error.server",
  rejected: "inbox:error.rejected",
  unknown: "inbox:error.unknown",
  /** The user cancelled the capture before it ran (capture.cancel, 2dn.1). */
  cancelled: "inbox:error.cancelled",
  /** Legacy video uploads created before social-video import shipped. */
  videoUnavailable: "inbox:error.videoUnavailable",
  instagramLoginRequired: "inbox:error.instagramLoginRequired",
  instagramCookieUnreadable: "inbox:error.instagramCookieUnreadable",
  instagramNoVideo: "inbox:error.instagramNoVideo",
  youtubeLoginRequired: "inbox:error.youtubeLoginRequired",
  youtubeNoVideo: "inbox:error.youtubeNoVideo",
  videoTooLarge: "inbox:error.videoTooLarge",
  videoTooLong: "inbox:error.videoTooLong",
  videoToolsUnavailable: "inbox:error.videoToolsUnavailable",
  transcriptionModelNotConfigured:
    "inbox:error.transcriptionModelNotConfigured",
  /** Image import without a configured vision model (2dn.9): no OCR fallback
   * ships, so the job fails up front — the capture screen disables the
   * photo lane for the same reason (settings.capabilities.hasVision). */
  visionModelNotConfigured: "inbox:error.visionModelNotConfigured",
  /** The vision step (2dn.9) sends at most 4 images in one model call; a
   * capture with more photos than that cannot be transcribed honestly. */
  tooManyPhotos: "inbox:error.tooManyPhotos",
  /** The vision step: the photo(s) did not show a recognisable recipe. */
  photoNoRecipe: "inbox:error.photoNoRecipe",
  /** The vision step: the job row carries no usable photo blobs. */
  noPhotosToRead: "inbox:error.noPhotosToRead",
  /** The vision step: sharp could not decode an uploaded photo (corrupt
   * bytes, an unsupported/undecodable container, ...). */
  photoUnreadable: "inbox:error.photoUnreadable",
  /** The vision step: the photo's blob is gone from storage. */
  photoMissing: "inbox:error.photoMissing",
  /** The fetch step (2dn.2): the page answered non-successfully (404/403). */
  pageUnavailable: "inbox:error.pageUnavailable",
  /** The fetch/structure step: nothing was recognisably a recipe. */
  pageNoRecipe: "inbox:error.pageNoRecipe",
  /** The fetch step: response exceeded the size cap. */
  pageTooLarge: "inbox:error.pageTooLarge",
  /** The fetch step: SSRF guard refused the address. */
  addressNotAllowed: "inbox:error.addressNotAllowed",
  /** The parse_ingredients step (2dn.6): the batch count slipped after the
   * repair retry — the user must retry the import. */
  parseMismatch: "inbox:error.parseMismatch",
  /** The translate step (2dn.5): the batch count slipped or quantities
   * changed after the repair retry — nothing was written; the user must
   * retry the import. */
  translateMismatch: "inbox:error.translateMismatch",
  /** The translate step (2dn.5): the recipe row was edited while the model
   * call was in flight — the translation was discarded, not merged. */
  translateRace: "inbox:error.translateRace",
} as const;

/** English prose for each catalogue key — logs and non-UI surfaces only.
 * (The web en/pl locale files duplicate the en side for DISPLAY; this map
 * is what pino sees and what a client without the key falls back to.) */
const IMPORT_ERROR_TEXT: Record<
  (typeof IMPORT_ERROR_KEYS)[keyof typeof IMPORT_ERROR_KEYS],
  string
> = {
  [IMPORT_ERROR_KEYS.permanent]: "The import failed.",
  [IMPORT_ERROR_KEYS.modelNotConfigured]:
    "The AI service this import needs is not configured.",
  [IMPORT_ERROR_KEYS.exhausted]:
    "We couldn't finish this import after several tries. You can retry it from the inbox.",
  [IMPORT_ERROR_KEYS.transient]:
    "Processing hit a temporary problem and will retry automatically.",
  [IMPORT_ERROR_KEYS.busy]:
    "The AI service is busy — this import will retry automatically.",
  [IMPORT_ERROR_KEYS.server]:
    "The AI service had a problem — this import will retry automatically.",
  [IMPORT_ERROR_KEYS.rejected]:
    "The AI service rejected this import as invalid.",
  [IMPORT_ERROR_KEYS.unknown]:
    "We couldn't finish processing this import. You can retry it from the inbox.",
  [IMPORT_ERROR_KEYS.cancelled]: "This import was cancelled.",
  [IMPORT_ERROR_KEYS.videoUnavailable]: "Video import is not available yet.",
  [IMPORT_ERROR_KEYS.instagramLoginRequired]:
    "Instagram requires a valid login cookie for this video.",
  [IMPORT_ERROR_KEYS.instagramCookieUnreadable]:
    "The configured Instagram cookie file cannot be read.",
  [IMPORT_ERROR_KEYS.instagramNoVideo]:
    "This Instagram post does not contain a downloadable video.",
  [IMPORT_ERROR_KEYS.youtubeLoginRequired]:
    "YouTube requires a valid logged-in cookie for this video.",
  [IMPORT_ERROR_KEYS.youtubeNoVideo]:
    "This YouTube URL does not contain a downloadable video.",
  [IMPORT_ERROR_KEYS.videoTooLarge]:
    "The video is too large to import (maximum {maxMb} MB).",
  [IMPORT_ERROR_KEYS.videoTooLong]:
    "The video is too long to import (maximum {maxMinutes} minutes).",
  [IMPORT_ERROR_KEYS.videoToolsUnavailable]:
    "Video import needs yt-dlp, ffmpeg, and ffprobe on the server.",
  [IMPORT_ERROR_KEYS.transcriptionModelNotConfigured]:
    "Video import needs a transcription model. Ask your instance admin to configure MODEL_TRANSCRIPTION.",
  [IMPORT_ERROR_KEYS.visionModelNotConfigured]:
    "Image import needs a vision model. Ask your instance admin to configure MODEL_VISION.",
  [IMPORT_ERROR_KEYS.tooManyPhotos]:
    "Image import supports at most {max} photos.",
  [IMPORT_ERROR_KEYS.photoNoRecipe]:
    "The photo(s) do not contain a recognisable recipe.",
  [IMPORT_ERROR_KEYS.noPhotosToRead]: "This import has no photos to read.",
  [IMPORT_ERROR_KEYS.photoUnreadable]:
    "One of the uploaded photos could not be read as an image.",
  [IMPORT_ERROR_KEYS.photoMissing]:
    "The uploaded photo is no longer in storage.",
  [IMPORT_ERROR_KEYS.pageUnavailable]:
    "The page could not be opened (HTTP {status}).",
  [IMPORT_ERROR_KEYS.pageNoRecipe]:
    "The page does not contain a recognisable recipe.",
  [IMPORT_ERROR_KEYS.pageTooLarge]: "The page is too large to import.",
  [IMPORT_ERROR_KEYS.addressNotAllowed]: "This address is not allowed.",
  [IMPORT_ERROR_KEYS.parseMismatch]:
    "The ingredient parser returned the wrong number of lines (expected {expected}). You can retry the import from the inbox.",
  [IMPORT_ERROR_KEYS.translateMismatch]:
    "The translator could not produce a faithful translation. You can retry the import from the inbox.",
  [IMPORT_ERROR_KEYS.translateRace]:
    "The recipe was changed while it was being translated. You can retry the import from the inbox.",
};

/**
 * The UserMessage that may reach import_jobs.last_error (raz.25). Every
 * branch returns a stable key + params — a raw provider error message
 * (often a stack trace, key name, or internal URL) never survives this
 * function. The client translates the key; `text` is the English fallback
 * for logs and unknown keys.
 *
 * `exhausted` (transient/unknown failures after the final retry) swaps the
 * "will retry automatically" phrasing for a terminal one — that job is not
 * coming back on its own.
 */
export function userReadableMessage(
  err: unknown,
  opts?: { exhausted?: boolean },
): UserMessage {
  if (err instanceof PermanentError) {
    return (
      err.userMessage ?? {
        key: IMPORT_ERROR_KEYS.permanent,
        text: err.message,
      }
    );
  }
  if (err instanceof AppError && err.appCode === "MODEL_NOT_CONFIGURED") {
    return {
      key: IMPORT_ERROR_KEYS.modelNotConfigured,
      text: err.message,
    };
  }
  if (opts?.exhausted) {
    return { key: IMPORT_ERROR_KEYS.exhausted };
  }
  if (err instanceof TransientError) {
    return { key: IMPORT_ERROR_KEYS.transient };
  }
  const status = httpStatus(err);
  if (status === 429) {
    return { key: IMPORT_ERROR_KEYS.busy };
  }
  if (status !== undefined && status >= 500) {
    return { key: IMPORT_ERROR_KEYS.server };
  }
  if (status !== undefined) {
    return { key: IMPORT_ERROR_KEYS.rejected };
  }
  return { key: IMPORT_ERROR_KEYS.unknown };
}

/** English plain-text rendering of a UserMessage — for logs only. The user
 * display path is the client's translation; this exists so a pino line is
 * readable without looking up a key. Falls back to the raw key when the
 * catalogue has no entry (handlers may supply their own keys). */
export function userMessageText(msg: UserMessage): string {
  return (
    IMPORT_ERROR_TEXT[msg.key as keyof typeof IMPORT_ERROR_TEXT] ?? msg.key
  );
}

/**
 * Marks the import_job failed with a mapped last_error. Call this from a
 * handler's catch site when classifyRetry says "fail-fast", then return
 * WITHOUT rethrowing — a rethrow would make graphile-worker retry (and
 * eventually permanently fail, with a raw error in its tables) a job whose
 * outcome is already recorded in import_jobs.
 *
 * Goes through advance() — the one function that may write job status — so
 * the state change ALSO publishes the job_status event the inbox renders
 * live (a raw UPDATE here would leave the frontend stale until refresh,
 * since the failure is exactly the change that must surface immediately).
 * Throws CONFLICT if the transition is illegal (the row moved on while the
 * task ran) — callers decide whether that is worth swallowing.
 *
 * last_error stores the JSON-serialized UserMessage (raz.25); the client
 * parses and translates it. The plain-text rendering is for logs only.
 */
export async function failImportJob(
  txOrDb: Db | DbTx,
  jobId: string,
  err: unknown,
  opts?: { exhausted?: boolean },
): Promise<void> {
  const message = userReadableMessage(err, opts);
  logger.warn(
    { jobId, err, message, text: userMessageText(message) },
    "import job failed (fail-fast)",
  );
  await advance(txOrDb, jobId, {
    status: "failed",
    error: JSON.stringify(message),
  });
}

/**
 * failImportJob that tolerates the job row having moved on: a concurrent
 * accept/cancel/dismiss can land the job in done/duplicate while this task's
 * failure is being recorded, and advance() then raises CONFLICT (where the
 * old raw UPDATE would have silently clobbered the newer state back to
 * failed). Swallow the CONFLICT — the row is the source of truth — and let
 * any other error propagate to the queue's retry machinery.
 */
async function failFast(
  db: Db,
  jobId: string,
  err: unknown,
  opts?: { exhausted?: boolean },
): Promise<void> {
  try {
    await failImportJob(db, jobId, err, opts);
  } catch (failErr) {
    if (failErr instanceof AppError && failErr.appCode === "CONFLICT") {
      logger.warn(
        { jobId, err: failErr },
        "import failure not recorded: job state moved on",
      );
      return;
    }
    throw failErr;
  }
}

/**
 * Wrapper for one import pipeline step inside a job handler. Applies the
 * failure policy: anything classifyRetry deems fail-fast (PermanentError,
 * MODEL_NOT_CONFIGURED, non-transient HTTP statuses) is recorded on the
 * import_job and swallowed — do NOT rethrow, or the queue would retry a
 * decided failure. Everything else (TransientError, unknown, 429/5xx)
 * rethrows for graphile-worker to retry with backoff.
 *
 * ENTRY ADVANCE: the step advances the job into running BEFORE its body
 * runs (queued -> running for a fresh job and for a retried one — attempts
 * +1, the documented run-entry count; no-op for the running -> running
 * step advances in between). Without it, a job that fails at its FIRST
 * step would never enter running and would report attempts 0 after one
 * real try (the fetch step, 2dn.2, was the first step that could fail).
 * The advance also publishes the job_status event the inbox renders.
 *
 * RETRY EXHAUSTION: transient failures eventually hit maxAttempts, after
 * which the queue stops retrying and the import_job would sit forever in its
 * old status with a NULL last_error. The hook here catches that on the final
 * attempt (helpers.job.attempts >= helpers.job.max_attempts) and writes the
 * terminal state — status 'failed', a "retry from the inbox" message — before
 * swallowing. Import steps route through this wrapper.
 *
 * ```ts
 * defineTask("imports.extract", {
 *   schema: z.object({ importJobId: z.string().uuid() }),
 *   run: async ({ payload, helpers }) => {
 *     await runImportStep({
 *       jobId: payload.importJobId,
 *       helpers,
 *       run: async () => {
 *         // provider calls, parsing, writes…
 *       },
 *     });
 *   },
 * });
 * ```
 */
export async function runImportStep(opts: {
  jobId: string;
  /** The executing job's helpers — attempts/max_attempts detect the last try. */
  helpers: JobHelpers;
  run: () => Promise<void>;
}): Promise<void> {
  const { jobId, helpers, run } = opts;
  try {
    // See ENTRY ADVANCE above. A CONFLICT here (the job was cancelled or
    // otherwise moved on while this task was queued) is caught by the same
    // swallow branch below as any other illegal transition.
    await advance(db, jobId, { status: "running" });
    await run();
  } catch (err) {
    // An illegal transition (CONFLICT from advance/chain) means the job row
    // has already moved past this task's step — a concurrent cancel marked
    // it failed, or a retry/acceptance changed its state. The row is the
    // source of truth (T6): this task's work is moot, retrying cannot help
    // (the transition will be illegal forever, so classifyRetry's default
    // 'retry' would just burn attempts and clobber last_error), and writing
    // a new last_error would overwrite the user-facing message (e.g. the
    // cancel text). Swallow — the queue completes this task and moves on.
    if (err instanceof AppError && err.appCode === "CONFLICT") {
      logger.warn({ jobId, err }, "import step skipped: job state moved on");
      return;
    }
    const decision = classifyRetry(err);
    if (decision === "fail-fast") {
      await failFast(db, jobId, err);
      return;
    }
    // Transient/unknown: normal path rethrows for backoff. On the FINAL
    // attempt there is no next retry — record the terminal state now, then
    // swallow (the queue would otherwise hold the job as permanently failed
    // while import_jobs still says queued/running).
    if (helpers.job.attempts >= helpers.job.max_attempts) {
      await failFast(db, jobId, err, { exhausted: true });
      return;
    }
    throw err;
  }
}

function httpStatus(err: unknown): number | undefined {
  if (typeof err === "object" && err !== null && "status" in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return undefined;
}
