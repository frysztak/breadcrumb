/**
 * imports.structure (breadcrumb-2dn.4, T6/T7.1): turn a fetched source into
 * the first durable recipe draft. The deterministic JSON-LD map is already a
 * RecipeDraft-equivalent, so it bypasses the model completely; ragged JSON-LD
 * uses its compact raw object, and reader paths use semantic text plus any
 * sparse structured metadata retained by fetch.
 */

import { asc, eq } from "drizzle-orm";

import { structureSystemPrompt } from "../../ai/prompts/structure.js";
import { callStructured } from "../../ai/structured.js";
import type { AiProvider } from "../../ai/provider.js";
import { db } from "../../db/client.js";
import {
  importJobs,
  ingredientLines,
  recipeImages,
  recipes,
  sourceImages,
  sources,
  steps,
} from "../../db/schema/index.js";
import {
  recipeDraftSchema,
  sanitiseRecipeDraft,
  type RecipeDraft,
} from "../../domain/import/schemas.js";
import { chain } from "../../domain/jobs/state.js";
import { AppError } from "../../errors.js";
import { defineTask } from "../index.js";
import { IMPORT_ERROR_KEYS, PermanentError, runImportStep } from "../retry.js";
import { importJobPayloadSchema, loadImportJob } from "./imports.js";

/**
 * Reader text may be a 200k-character pasted capture. This reserves about
 * 8,000 tokens for source material (using the conservative 4 chars/token
 * estimate), leaving room for the structured response. The head is always
 * retained and later list-shaped lines are appended in source order.
 */
export const READER_TEXT_TOKEN_BUDGET = 8_000;
export const MAX_READER_TEXT_CHARS = READER_TEXT_TOKEN_BUDGET * 4;
const READER_TEXT_HEAD_CHARS = 12_000;
const TRUNCATION_MARKER =
  "\n\n[...reader text truncated; list sections retained...]\n\n";

/**
 * Truncates prose while retaining the beginning and list items elsewhere in
 * the page. Recipe blogs commonly put a narrative first and bullet/numbered
 * ingredient/instruction lists much later, so a plain prefix would discard
 * the useful source material.
 */
export function truncateReaderText(text: string): string {
  if (text.length <= MAX_READER_TEXT_CHARS) return text;

  const head = text.slice(0, READER_TEXT_HEAD_CHARS);
  const remaining =
    MAX_READER_TEXT_CHARS - head.length - TRUNCATION_MARKER.length;
  if (remaining <= 0) return head.slice(0, MAX_READER_TEXT_CHARS);

  const listLines = text
    .split(/\r?\n/)
    .filter((line) => /^\s*(?:[-*•]|\d+[.)])\s+\S/.test(line))
    .join("\n");
  return `${head}${TRUNCATION_MARKER}${listLines.slice(0, remaining)}`;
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
  // `mappedData` is written only by the deterministic fetch mapper. It is
  // intentionally the signal rather than `extractionPath`: old queued jobs
  // still skip the model correctly after a deploy that added the path column.
  if (source?.mappedData !== null && source?.mappedData !== undefined) {
    const mapped = draftFromMappedData(source.mappedData);
    if (mapped === null) throw noRecipe();
    return mapped;
  }

  let user: string;
  if (job.extractionPath === "jsonld_ragged") {
    if (
      source?.structuredData === null ||
      source?.structuredData === undefined
    ) {
      throw noRecipe();
    }
    user = `Raw JSON-LD recipe data:\n${JSON.stringify(source.structuredData)}`;
  } else {
    const readerText = source?.readerText ?? job.readerText;
    if (
      readerText === null ||
      readerText === undefined ||
      readerText.trim() === ""
    ) {
      throw noRecipe();
    }
    const structuredContext =
      source?.structuredData === null || source?.structuredData === undefined
        ? ""
        : `Structured recipe metadata (may be incomplete):\n${JSON.stringify(source.structuredData)}\n\n`;
    user = `${structuredContext}Reader text:\n${truncateReaderText(readerText)}`;
  }

  try {
    const draft = await callStructured({
      task: "extraction",
      schema: recipeDraftSchema,
      system: structureSystemPrompt(),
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
    ingredients: Array.isArray(mapped.ingredients)
      ? mapped.ingredients.map((rawText) => ({ rawText }))
      : mapped.ingredients,
    steps: Array.isArray(mapped.steps)
      ? mapped.steps.map((text) => ({ text }))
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

    const [recipe] = await tx
      .insert(recipes)
      .values({
        title: draft.title,
        language: draft.language,
        servings: draft.servings === null ? null : String(draft.servings),
        notes: draft.notes,
        state: "draft",
        importedByUserId: job.createdByUserId,
      })
      .returning({ id: recipes.id });
    if (recipe === undefined) {
      throw new Error("structure: recipe insert returned no row");
    }

    await tx.insert(steps).values(
      draft.steps.map((step, position) => ({
        recipeId: recipe.id,
        position,
        text: step.text,
      })),
    );
    await tx.insert(ingredientLines).values(
      draft.ingredients.map((ingredient, position) => ({
        recipeId: recipe.id,
        position,
        rawText: ingredient.rawText,
        quantityMin: null,
        quantityMax: null,
        quantityRaw: null,
        unit: null,
        foodId: null,
        prepNote: null,
        matchState: "unmatched" as const,
      })),
    );

    await tx
      .update(sources)
      .set({ recipeId: recipe.id })
      .where(eq(sources.importJobId, job.id));

    // Page images were downloaded by fetch into source_images. Copy their
    // ordering to the recipe and designate the first as its main image.
    const images = await tx
      .select({ blobId: sourceImages.blobId })
      .from(sourceImages)
      .innerJoin(sources, eq(sourceImages.sourceId, sources.id))
      .where(eq(sources.importJobId, job.id))
      .orderBy(asc(sources.capturedAt), asc(sourceImages.position));
    if (images.length > 0) {
      const inserted = await tx
        .insert(recipeImages)
        .values(
          images.map((image, position) => ({
            recipeId: recipe.id,
            blobId: image.blobId,
            position,
          })),
        )
        .returning({ id: recipeImages.id });
      const mainImage = inserted[0];
      if (mainImage === undefined) {
        throw new Error("structure: recipe image insert returned no row");
      }
      await tx
        .update(recipes)
        .set({ mainImageId: mainImage.id })
        .where(eq(recipes.id, recipe.id));
    }

    await tx
      .update(importJobs)
      .set({ recipeId: recipe.id })
      .where(eq(importJobs.id, job.id));
    await chain(tx, job.id, job.translate ? "translate" : "parse_ingredients", {
      importJobId: job.id,
    });
  });
}

function noRecipe(): PermanentError {
  return new PermanentError("the page did not contain a recognisable recipe", {
    key: IMPORT_ERROR_KEYS.pageNoRecipe,
  });
}
