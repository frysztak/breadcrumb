/**
 * imports.structure (breadcrumb-2dn.4, T6/T7.1): turn a fetched source into
 * the first durable recipe draft. Fetched structured data is sent to the
 * model together with reader text when available, because schema markup can
 * be complete-looking while omitting quantities or other recipe details.
 * Legacy mapped-only sources still use their deterministic draft.
 */

import { asc, eq } from "drizzle-orm";

import { structureSystemPrompt } from "../../ai/prompts/structure.js";
import { callStructured } from "../../ai/structured.js";
import type { AiProvider } from "../../ai/provider.js";
import { db } from "../../db/client.js";
import { importJobs, sourceImages, sources } from "../../db/schema/index.js";
import {
  recipeDraftSchema,
  sanitiseRecipeDraft,
  type RecipeDraft,
} from "../../domain/import/schemas.js";
import { AppError } from "../../errors.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";
import { persistDraft as persistDraftRow } from "./persist-draft.js";

/**
 * Reader text may be a 200k-character pasted capture. This reserves about
 * 8,000 tokens for source material (using the conservative 4 chars/token
 * estimate), leaving room for the structured response. Page captures retain
 * the head and later list-shaped lines; text captures also retain the tail so
 * a recipe at the end of a long chat remains available.
 */
export const READER_TEXT_TOKEN_BUDGET = 8_000;
export const MAX_READER_TEXT_CHARS = READER_TEXT_TOKEN_BUDGET * 4;
const READER_TEXT_HEAD_CHARS = 12_000;
const TRUNCATION_MARKER =
  "\n\n[...reader text truncated; list sections retained...]\n\n";
const TEXT_TRUNCATION_MARKER =
  "\n\n[...pasted text truncated; beginning and end retained...]\n\n";

/**
 * Truncates prose while retaining the beginning and list items elsewhere in
 * the page. Recipe blogs commonly put a narrative first and bullet/numbered
 * ingredient/instruction lists much later, so a plain prefix would discard
 * the useful source material. Text captures use a head-and-tail variant so a
 * recipe at the end of a long chat is not discarded.
 */
export function truncateReaderText(
  text: string,
  options: { preserveTail?: boolean } = {},
): string {
  if (text.length <= MAX_READER_TEXT_CHARS) return text;

  const marker = options.preserveTail
    ? TEXT_TRUNCATION_MARKER
    : TRUNCATION_MARKER;
  const head = text.slice(0, READER_TEXT_HEAD_CHARS);
  const remaining = MAX_READER_TEXT_CHARS - head.length - marker.length;
  if (remaining <= 0) return head.slice(0, MAX_READER_TEXT_CHARS);

  if (options.preserveTail) {
    return `${head}${marker}${text.slice(-remaining)}`;
  }

  const listLines = text
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line))
    .join("\n");
  return `${head}${marker}${listLines.slice(0, remaining)}`;
}

export const structureTask = defineTask({
  name: "imports.structure",
  schema: importJobPayloadSchema,
  run: async ({ payload, helpers }) => {
    await runImportStep({
      jobId: payload.importJobId,
      helpers,
      run: () => structureImport(payload.importJobId),
    });
  },
});

/** Exported for focused database-backed tests; production enters via the task. */
export async function structureImport(
  jobId: string,
  opts: { provider?: AiProvider } = {},
): Promise<void> {
  const job = await loadImportJob(jobId);

  const [source] = await db
    .select()
    .from(sources)
    .where(eq(sources.importJobId, jobId))
    .orderBy(asc(sources.capturedAt))
    .limit(1);

  const draft = await draftFor(job, source, opts.provider);
  await persistDraft(job, source, draft);
}

async function draftFor(
  job: typeof importJobs.$inferSelect,
  source: typeof sources.$inferSelect | undefined,
  provider: AiProvider | undefined,
): Promise<RecipeDraft> {
  // A mapped-only source predates the raw structured-data handoff. Keep it
  // readable for retries/re-extraction, but never let mappedData short-circuit
  // a source that also has raw structured data: the latter must reach the LLM.
  if (
    (source?.structuredData === null || source?.structuredData === undefined) &&
    source?.mappedData !== null &&
    source?.mappedData !== undefined
  ) {
    const mapped = draftFromMappedData(source.mappedData);
    if (mapped === null) throw noRecipe();
    return mapped;
  }

  const readerText = source?.readerText ?? job.readerText;
  const textCapture = job.inputKind === "text";
  const videoCapture = source?.kind === "video";
  const truncateOptions =
    textCapture || videoCapture ? { preserveTail: true } : undefined;
  let user: string;
  if (videoCapture) {
    if (
      readerText === null ||
      readerText === undefined ||
      readerText.trim() === ""
    ) {
      throw noRecipe();
    }
    user = `Social-video source text (caption and transcript are labelled):\n${truncateReaderText(readerText, truncateOptions)}`;
  } else if (
    source?.structuredData !== null &&
    source?.structuredData !== undefined
  ) {
    const readerContext =
      readerText === null ||
      readerText === undefined ||
      readerText.trim() === ""
        ? ""
        : `\n\nPage text:\n${truncateReaderText(readerText, truncateOptions)}`;
    user = `Structured recipe data (may be incomplete):\n${JSON.stringify(source.structuredData)}${readerContext}`;
  } else {
    if (
      readerText === null ||
      readerText === undefined ||
      readerText.trim() === ""
    ) {
      throw noRecipe();
    }
    user = textCapture
      ? `Pasted text (unstructured input):\n${truncateReaderText(readerText, truncateOptions)}`
      : `Reader text:\n${truncateReaderText(readerText, truncateOptions)}`;
  }

  try {
    const draft = await callStructured({
      task: "extraction",
      schema: recipeDraftSchema,
      system: structureSystemPrompt(
        videoCapture ? "video" : textCapture ? "text" : "page",
      ),
      user,
      userId: job.createdByUserId,
      jobId: job.id,
      provider,
    });
    const sane = sanitiseRecipeDraft(draft);
    if (sane === null) throw noRecipe();
    return sane;
  } catch (err) {
    // The gateway made the one permitted repair call before it returned this
    // validation failure. Do not send another model request here.
    if (err instanceof AppError && err.appCode === "VALIDATION") {
      throw noRecipe();
    }
    throw err;
  }
}

function draftFromMappedData(value: unknown): RecipeDraft | null {
  if (typeof value !== "object" || value === null) return null;
  const mapped = value as Record<string, unknown>;
  const parsed = recipeDraftSchema.safeParse({
    title: mapped.title,
    language: mapped.language,
    servings: mapped.servings,
    notes: mapped.notes,
    // Keep both the current object shape and old string-only mapped_data
    // rows readable across deploys. The latter have no section metadata.
    ingredients: Array.isArray(mapped.ingredients)
      ? mapped.ingredients.map((ingredient) =>
          typeof ingredient === "string"
            ? { rawText: ingredient, section: null }
            : ingredient,
        )
      : mapped.ingredients,
    steps: Array.isArray(mapped.steps)
      ? mapped.steps.map((step) =>
          typeof step === "string" ? { text: step, section: null } : step,
        )
      : mapped.steps,
  });
  return parsed.success ? sanitiseRecipeDraft(parsed.data) : null;
}

async function persistDraft(
  job: typeof importJobs.$inferSelect,
  source: typeof sources.$inferSelect | undefined,
  draft: RecipeDraft,
): Promise<void> {
  await db.transaction(async (tx) => {
    // Text captures bypass fetch. Their text already lives on import_jobs;
    // adding a synthetic source type would expand the fixed provenance enum
    // for no user-visible benefit. URL/image paths must have a fetch/vision
    // source — silently inventing one would conceal a corrupted pipeline row.
    if (source === undefined && job.inputKind !== "text") {
      throw noRecipe();
    }

    // Page images were downloaded by fetch into source_images. Copy their
    // ordering to the recipe and designate the first as its main image.
    const images = await tx
      .select({ blobId: sourceImages.blobId })
      .from(sourceImages)
      .innerJoin(sources, eq(sourceImages.sourceId, sources.id))
      .where(eq(sources.importJobId, job.id))
      .orderBy(asc(sources.capturedAt), asc(sourceImages.position));

    await persistDraftRow({
      tx,
      job,
      source,
      draft,
      imageBlobIds: images.map((image) => image.blobId),
      nextStep: job.translate ? "translate" : "parse_ingredients",
    });
  });
}

function noRecipe(): PermanentError {
  return new PermanentError("the page did not contain a recognisable recipe", {
    key: IMPORT_ERROR_KEYS.pageNoRecipe,
  });
}
