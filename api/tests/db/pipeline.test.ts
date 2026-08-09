import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

import * as schema from "../../src/db/schema/index.js";

/**
 * breadcrumb-raz.7 acceptance + review fixes: pipeline + per-user tables land
 * with migration 0004. Starts a throwaway vchord-postgres container, applies
 * the real migration chain, and verifies:
 *
 *  - every table exists with its indexes (partial notifications index, desc
 *    import_jobs cursor index, cascade-target + owner indexes) and NOT NULL
 *    created_at on cursor-key tables
 *  - blobs.sha256 is unique (content addressing)
 *  - deleting a recipe nulls import_jobs.recipe_id (set null, inbox survives)
 *  - import_jobs defaults: status 'queued', translate true
 *  - import_jobs.updated_at advances on update ($onUpdate)
 *  - deleting a user cascades owned data (collections, cook_log,
 *    nutrition_profiles, import_jobs, notifications) and set-nulls
 *    ai_usage.user_id (review fix)
 *  - cook_log dedupes (user_id, recipe_id, cooked_on); collection_recipes
 *    enforces unique position per collection
 *  - the raz.5 blob_id columns are now real FKs (follow-up ALTERs)
 */

let container: StartedPostgreSqlContainer;
let db: NodePgDatabase<typeof schema>;
let pool: Pool;

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  ({ db, pool } = await import("../../src/db/client.js"));

  await migrate(db, {
    migrationsFolder: fileURLToPath(
      new URL("../../src/db/migrations", import.meta.url),
    ),
  });
}, 180_000);

afterAll(async () => {
  await pool.end();
  await container.stop();
}, 60_000);

async function insertUser(email = "importer@example.com") {
  const [row] = await db
    .insert(schema.users)
    .values({ email, passwordHash: "h", displayName: "Importer" })
    .returning({ id: schema.users.id });
  return row;
}

describe("pipeline + per-user schema (breadcrumb-raz.7)", () => {
  it("creates every table with its indexes and NOT NULL created_at", async () => {
    const tables = await db.execute(sql`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public'
        AND tablename IN ('import_jobs', 'blobs', 'ai_usage', 'collections',
                          'collection_recipes', 'cook_log',
                          'nutrition_profiles', 'notifications')
      ORDER BY tablename
    `);
    expect(tables.rows.map((r) => r.tablename)).toEqual([
      "ai_usage",
      "blobs",
      "collection_recipes",
      "collections",
      "cook_log",
      "import_jobs",
      "notifications",
      "nutrition_profiles",
    ]);

    const indexes = await db.execute(sql`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND indexname IN ('import_jobs_user_created_idx',
                          'import_jobs_status_idx',
                          'ai_usage_user_created_idx',
                          'notifications_unread_user_idx',
                          'collection_recipes_recipe_id_idx',
                          'collections_owner_user_id_idx',
                          'cook_log_recipe_id_idx')
      ORDER BY indexname
    `);
    const defs = indexes.rows.map((r) => r.indexdef).join("\n");
    expect(defs).toContain("(created_by_user_id, created_at DESC)");
    expect(defs).toContain(
      "(user_id, created_at DESC) WHERE (read_at IS NULL)",
    );
    expect(defs).toContain("(user_id, created_at)");
    expect(defs).toContain(
      "ON public.collection_recipes USING btree (recipe_id)",
    );
    expect(defs).toContain("ON public.collections USING btree (owner_user_id)");
    expect(defs).toContain("ON public.cook_log USING btree (recipe_id)");

    // Cursor-key created_at columns must be NOT NULL (review fix: NULLS FIRST
    // in DESC indexes would pin explicit-null rows to the top forever).
    const nullable = await db.execute(sql`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name = 'created_at'
        AND is_nullable = 'YES'
        AND table_name IN ('import_jobs', 'blobs', 'ai_usage', 'notifications')
    `);
    expect(nullable.rows).toEqual([]);
  });

  it("rejects a second blob with the same sha256 (content addressing)", async () => {
    await db.insert(schema.blobs).values({
      sha256: "a".repeat(64),
      size: 100,
      mime: "image/jpeg",
      backendKey: "img/a",
    });

    await expect(
      Promise.resolve(
        db.insert(schema.blobs).values({
          sha256: "a".repeat(64),
          size: 200,
          mime: "image/png",
          backendKey: "img/b",
        }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/) },
    });
  });

  it("defaults import_jobs to status 'queued' and translate true", async () => {
    const user = await insertUser();
    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "url",
        inputRef: "https://x.example/1",
      })
      .returning({
        status: schema.importJobs.status,
        translate: schema.importJobs.translate,
        attempts: schema.importJobs.attempts,
      });
    expect(job).toEqual({ status: "queued", translate: true, attempts: 0 });
  });

  it("advances updated_at on update ($onUpdate)", async () => {
    const user = await insertUser("updated@example.com");
    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "url",
        inputRef: "https://x.example/2",
      })
      .returning({
        id: schema.importJobs.id,
        updatedAt: schema.importJobs.updatedAt,
      });

    const before = new Date(job.updatedAt).getTime();
    await new Promise((r) => setTimeout(r, 5));
    await db
      .update(schema.importJobs)
      .set({ status: "running", step: "fetch" })
      .where(eq(schema.importJobs.id, job.id));

    const [after] = await db
      .select({ updatedAt: schema.importJobs.updatedAt })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(new Date(after.updatedAt).getTime()).toBeGreaterThan(before);
  });

  it("nulls import_jobs.recipe_id when the recipe is deleted (inbox survives)", async () => {
    const user = await insertUser("survivor@example.com");
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Bigos" })
      .returning({ id: schema.recipes.id });

    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "text",
        inputRef: "bigos.txt",
        status: "done",
        recipeId: recipe.id,
      })
      .returning({ id: schema.importJobs.id });

    await db.delete(schema.recipes).where(eq(schema.recipes.id, recipe.id));

    const [survived] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, job.id));
    expect(survived).toMatchObject({ status: "done" });
    expect(survived.recipeId).toBeNull();
  });

  it("cascades owned data and set-nulls ai_usage.user_id on user delete", async () => {
    const user = await insertUser("gone@example.com");
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Deletable" })
      .returning({ id: schema.recipes.id });

    const [job] = await db
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "url",
        inputRef: "https://x.example/3",
        status: "running",
      })
      .returning({ id: schema.importJobs.id });

    await db.insert(schema.collections).values({
      ownerUserId: user.id,
      name: "My list",
    });
    await db.insert(schema.cookLog).values({
      userId: user.id,
      recipeId: recipe.id,
      cookedOn: new Date("2026-08-01"),
    });
    await db.insert(schema.nutritionProfiles).values({
      userId: user.id,
      diet: "veggie",
    });
    await db.insert(schema.notifications).values({
      userId: user.id,
      kind: "import.done",
      payload: { jobId: job.id },
    });
    // ai_usage survives with user_id nulled (audit record).
    const [usage] = await db
      .insert(schema.aiUsage)
      .values({
        userId: user.id,
        jobId: job.id,
        task: "structure",
        model: "gpt-4o-mini",
        promptTokens: 10,
      })
      .returning({ id: schema.aiUsage.id });

    await db.delete(schema.users).where(eq(schema.users.id, user.id));

    const orphans = await Promise.all([
      db
        .select()
        .from(schema.importJobs)
        .where(eq(schema.importJobs.createdByUserId, user.id)),
      db
        .select()
        .from(schema.collections)
        .where(eq(schema.collections.ownerUserId, user.id)),
      db
        .select()
        .from(schema.cookLog)
        .where(eq(schema.cookLog.userId, user.id)),
      db
        .select()
        .from(schema.nutritionProfiles)
        .where(eq(schema.nutritionProfiles.userId, user.id)),
      db
        .select()
        .from(schema.notifications)
        .where(eq(schema.notifications.userId, user.id)),
    ]);
    expect(orphans).toEqual([[], [], [], [], []]);

    const [usageAfter] = await db
      .select()
      .from(schema.aiUsage)
      .where(eq(schema.aiUsage.id, usage.id));
    expect(usageAfter.userId).toBeNull();
    // job_id became a free-text trace (raz.21 #4: it must also carry
    // graphile-worker ids, which cannot satisfy an import_jobs FK) — the
    // audit row keeps the import job's id after the job itself is deleted.
    expect(usageAfter.jobId).toBe(job.id);
  });

  it("dedupes cook_log and enforces unique collection position", async () => {
    const user = await insertUser("logger@example.com");
    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Pancakes" })
      .returning({ id: schema.recipes.id });

    await db.insert(schema.cookLog).values({
      userId: user.id,
      recipeId: recipe.id,
      cookedOn: new Date("2026-08-02"),
    });
    await expect(
      Promise.resolve(
        db.insert(schema.cookLog).values({
          userId: user.id,
          recipeId: recipe.id,
          cookedOn: new Date("2026-08-02"),
        }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/) },
    });

    const [collection] = await db
      .insert(schema.collections)
      .values({ ownerUserId: user.id, name: "Dinner" })
      .returning({ id: schema.collections.id });

    await db.insert(schema.collectionRecipes).values({
      collectionId: collection.id,
      recipeId: recipe.id,
      position: 0,
    });
    await expect(
      Promise.resolve(
        db.insert(schema.collectionRecipes).values({
          collectionId: collection.id,
          recipeId: crypto.randomUUID(),
          position: 0,
        }),
      ),
    ).rejects.toMatchObject({
      cause: { message: expect.stringMatching(/duplicate key/) },
    });
  });

  it("enforces the raz.5 blob_id FKs added as follow-up ALTERs", async () => {
    const [blob] = await db
      .insert(schema.blobs)
      .values({
        sha256: "b".repeat(64),
        size: 10,
        mime: "image/jpeg",
        backendKey: "img/b",
      })
      .returning({ id: schema.blobs.id });

    const [recipe] = await db
      .insert(schema.recipes)
      .values({ title: "Test" })
      .returning({ id: schema.recipes.id });

    // Valid blob id resolves.
    await db.insert(schema.recipeImages).values({
      recipeId: recipe.id,
      blobId: blob.id,
      position: 0,
    });

    // Bogus blob id must fail the FK.
    await expect(
      Promise.resolve(
        db.insert(schema.recipeImages).values({
          recipeId: recipe.id,
          blobId: crypto.randomUUID(),
          position: 1,
        }),
      ),
    ).rejects.toMatchObject({
      cause: {
        message: expect.stringMatching(/violates foreign key constraint/),
      },
    });

    // sources.blob_id is nullable but references blobs too.
    await db.insert(schema.sources).values({ kind: "image", blobId: blob.id });
    await db.insert(schema.sources).values({ kind: "image" });
  });
});
