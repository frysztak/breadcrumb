import { createServer, type Server } from "node:http";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, inArray } from "drizzle-orm";
import type { Runner } from "graphile-worker";
import { run } from "graphile-worker";
import { Client, type Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
/** The client db type (with $client) — caller/state accept Db | DbTx. */
type ClientDb = (typeof import("../../src/db/client.js"))["db"];

/**
 * breadcrumb-2dn.2 acceptance, worker side: the REAL imports.fetch task
 * against a live graphile-worker runner and a local HTTP server. Covers:
 *
 *  - a WP Recipe Maker page (jsonld_clean): sources row with the RAW
 *    structured_data, the mapped draft, the final URL after redirects, and
 *    page images downloaded into the blob store (source_images)
 *  - an object-ingredient page (jsonld_ragged): raw blob stored, NO mapped
 *    draft, no crash
 *  - a story blog (reader_text): readable reader text stored
 *  - failure mapping: 404 -> permanent with the pageUnavailable message;
 *    a legacy image row (pre-2dn.9, step fetch) -> chains to vision_extract
 *  - every outcome chains onward (job lands in needs_review) or fails
 *    fail-fast (attempts stay 1)
 *
 * FETCH_ALLOW_PRIVATE_NETWORK is set BEFORE any src module loads (the
 * config snapshot is taken at import), so the task may fetch the local
 * test server — the flag is dev/test-only by design.
 */

/** Minimal valid JPEGs (magic bytes — file-type sniffs the header). The
 * second differs from the first by one byte so the two downloads produce
 * TWO content-addressed blob rows (identical bytes would dedupe to one). */
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const JPEG_BYTES_2 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x02,
]);

const WP_RECIPE_JSONLD = `{
  "@context": "https://schema.org",
  "@type": "Recipe",
  "name": "Bigos staropolski",
  "recipeYield": "4 servings",
  "recipeIngredient": [
    "500 g kapusty kiszonej",
    "300 g kiełbasy",
    "1 cebula"
  ],
  "recipeInstructions": [
    { "@type": "HowToStep", "text": "Poszatkuj kapustę." },
    { "@type": "HowToStep", "text": "Podsmaż kiełbasę i cebulę." },
    { "@type": "HowToStep", "text": "Duś wszystko razem 2 godziny." }
  ],
  "inLanguage": "pl-PL",
  "description": "Klasyczny polski bigos.",
  "image": ["IMG_URL_1", "IMG_URL_2", "IMG_URL_MISSING"]
}`;

// Image URLs are absolute on real pages (schema.org requires it) — the
// server handler substitutes the test host into the placeholder above.
const WP_RECIPE_JSONLD_WITH_IMAGES = () =>
  WP_RECIPE_JSONLD.replace("IMG_URL_1", `${baseUrl}/img1.jpg`)
    .replace("IMG_URL_2", `${baseUrl}/img2.jpg`)
    .replace("IMG_URL_MISSING", `${baseUrl}/img-missing.jpg`);

const RAGGED_JSONLD = `{
  "@type": "Recipe",
  "name": "Ragged",
  "recipeIngredient": [{ "name": "mąka", "amount": "500g" }, { "name": "jajka" }],
  "recipeInstructions": "wymieszaj i piecz"
}`;

const STORY_PAGE = `<!doctype html>
<html><head><title>My grandmother's bigos — A Food Blog</title></head>
<body>
<nav><a href="/">Home</a><a href="/shop">Shop</a></nav>
<aside class="sidebar"><h3>Popular posts</h3><ul><li><a href="/1">Other</a></li></ul>
  <div class="ad">BUY OUR COOKBOOK NOW</div></aside>
<main><article>
  <h1>My grandmother's bigos</h1>
  <p class="story">My grandmother first made this bigos for me in the winter of 1974, when the snow was up to the windowsills and the whole house smelled of sauerkraut and smoke.</p>
  <p class="story">She would wake up before dawn, put the biggest pot on the stove, and by lunchtime the kitchen was warm enough to dry your socks on the radiator. It was the dish she made when the family gathered, and she never wrote it down.</p>
  <p class="story">Years later I asked her for the recipe and she laughed — there was no recipe, just a pot, a spoon, and a nose for when it was ready. This is my attempt to capture what she did.</p>
  <h2>Ingredients</h2>
  <ul><li>1 kg sauerkraut</li><li>500 g smoked sausage</li><li>2 onions</li><li>a handful of dried mushrooms</li></ul>
  <h2>Instructions</h2>
  <ol><li>Chop the sauerkraut finely.</li><li>Fry the sausage and the onions until golden.</li><li>Simmer everything together for two hours.</li></ol>
</article></main>
<div class="comments"><h3>Comments</h3><p>User123: great recipe!</p></div>
<footer>© 2026 A Food Blog — privacy policy</footer>
</body></html>`;

/** A theme that marks up a Recipe node with only name/date/prepTime while
 * the real content lives in unmarked HTML (jadlonomia.com style). Readability
 * strongly prefers .text-content and misses the sibling #RecipeCard.
 */
const BODYLESS_MICRODATA_PAGE = `<!doctype html>
<html><head><title>Chili sin carne — Jadlonomia</title></head>
<body>
<article itemscope itemtype="http://schema.org/Recipe">
  <div class="layout"><div class="text-content">
    <h1>Chili sin carne</h1>
    <time itemprop="datePublished">3 stycznia 2014</time>
    ${`<p>${"Moje chili sin carne jest gęste, rozgrzewające i najlepiej smakuje na drugi dzień. ".repeat(12)}</p>`.repeat(3)}
  </div></div>
  <div id="RecipeCard">
    <h2 itemprop="name">Chili sin carne</h2>
    <ul class="list-unstyled"><li>Czas przygotowania: powyżej godziny <span itemprop="prepTime">180M</span></li></ul>
    <div class="font-bold subtitle">Składniki na 5 porcji:</div>
    <p>1 szklanka czerwonej fasoli<br>
      2 puszki pomidorów<br>
      1 cebula<br>
      2 ząbki czosnku<br>
      1 łyżka wędzonej papryki</p>
    <div class="font-bold subtitle">Przygotowanie:</div>
    <div><ol>
      <li>Podsmaż cebulę i czosnek.</li>
      <li>Dodaj pomidory i fasolę.</li>
      <li>Duś 30 minut, dopraw wędzoną papryką.</li>
    </ol></div>
  </div>
  <nav><ul><li><a href="/drukuj">Drukuj przepis</a></li><li><a href="/home">Strona główna</a></li></ul></nav>
  <section class="comments"><h2>Komentarze</h2><ul><li>Dodaj więcej soli</li><li>Pyszny przepis</li></ul></section>
  <nav class="pagination"><ol><li><a href="?page=1">1</a></li><li><a href="?page=2">2</a></li></ol></nav>
</article>
</body></html>`;

let container: StartedPostgreSqlContainer;
let db: ClientDb;
let pool: Pool;
let runner: Runner;
let server: Server;
let baseUrl: string;
let jobs: typeof import("../../src/jobs/index.js");
let listener: Client;
let userSeq = 0;

/** Wire events as received by the LISTEN client (pg_notify delivers on
 * commit, so this is exactly what the API's event bridge would see). */
interface WireEvent {
  userId: string;
  event: {
    type: string;
    jobId?: string;
    status?: string;
    step?: string | null;
  };
}

/** Events accumulated since the listener started, keyed for filtering. */
const received: WireEvent[] = [];
const jobStatusEvents = (jobId: string) =>
  received.filter(
    (w) => w.event.type === "job_status" && w.event.jobId === jobId,
  );

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(
  desc: string,
  fn: () => Promise<boolean>,
  timeoutMs = 30_000,
  intervalMs = 100,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn()) return;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for: ${desc}`);
}

async function uniqueUser() {
  userSeq += 1;
  const [row] = await db
    .insert(schema.users)
    .values({
      email: `fetch-${Date.now()}-${userSeq}@example.com`,
      passwordHash: "h",
      displayName: "Fetch",
    })
    .returning({ id: schema.users.id });
  return row!;
}

/** Job row + first task enqueued in ONE transaction (the ingest contract). */
async function enqueueUrlJob(url: string) {
  const user = await uniqueUser();
  const job = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(schema.importJobs)
      .values({
        createdByUserId: user.id,
        inputKind: "url",
        inputRef: url,
        step: "fetch",
      })
      .returning();
    await jobs.enqueue(
      tx,
      "imports.fetch",
      { importJobId: row!.id },
      {
        jobKey: `import:${row!.id}`,
      },
    );
    return row!;
  });
  return job;
}

async function readJob(id: string) {
  const [row] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id))
    .limit(1);
  return row!;
}

async function readSource(id: string) {
  const [row] = await db
    .select()
    .from(schema.sources)
    .where(eq(schema.sources.importJobId, id))
    .limit(1);
  return row;
}

beforeAll(async () => {
  container = await new PostgreSqlContainer(
    "tensorchord/vchord-postgres:pg18-v1.1.1",
  ).start();

  process.env.DATABASE_URL = container.getConnectionUri();
  process.env.FETCH_ALLOW_PRIVATE_NETWORK = "true";
  process.env.MODEL_EXTRACTION = "fixture-extraction";
  // match_foods' zero-candidate suggestion batch (2dn.22) uses the cheap
  // model; the test DB has no foods, so every parsed line goes there.
  process.env.MODEL_CHEAP = "fixture-cheap";

  ({ db, pool } = await import("../../src/db/client.js"));
  const { runMigrations } = await import("../../src/db/migrate.js");
  await runMigrations();
  // The pipeline's parse_ingredients step writes unit codes into
  // ingredient_lines.unit (FK to units); the app's operational setup is
  // migrations + `just db-seed`, so this integration container must seed the
  // closed unit set too.
  const { seedUnits } = await import("../../src/db/seed/units.js");
  await seedUnits(db);
  jobs = await import("../../src/jobs/index.js");
  await import("../../src/jobs/tasks/index.js"); // registers the real tasks
  const { _setProviderForTests } = await import("../../src/ai/client.js");
  const { ReplayClient } = await import("../helpers/ai-fixtures.js");
  _setProviderForTests(
    new ReplayClient([
      // 0: parse_ingredients for the CLEAN test (deterministic JSON-LD map,
      // no structure call — parse is this job's first chat): 3 pl lines.
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            lines: [
              {
                quantityMin: 500,
                quantityMax: null,
                unitRaw: "g",
                food: "kapusta",
                prepNote: null,
              },
              {
                quantityMin: 300,
                quantityMax: null,
                unitRaw: "g",
                food: "kiełbasa",
                prepNote: null,
              },
              {
                quantityMin: 1,
                quantityMax: null,
                unitRaw: null,
                food: "cebula",
                prepNote: null,
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 1: match_foods suggestion batch for the clean test (3 lines).
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({
            decisions: [
              {
                line: 1,
                decision: { decision: "suggest", names: ["kapusta kiszona"] },
              },
              {
                line: 2,
                decision: { decision: "suggest", names: ["kiełbasa"] },
              },
              {
                line: 3,
                decision: { decision: "suggest", names: ["cebula"] },
              },
            ],
          }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 1: structure for the ragged test.
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            title: "Extracted recipe",
            language: "en",
            servings: null,
            notes: null,
            ingredients: [{ rawText: "1 ingredient" }],
            steps: [{ text: "Cook it." }],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 2: parse_ingredients for the ragged test (en, 1 line).
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            lines: [
              {
                quantityMin: 1,
                quantityMax: null,
                unitRaw: null,
                food: "ingredient",
                prepNote: null,
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 3: match_foods suggestion batch for ragged test.
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({
            decisions: [
              {
                line: 1,
                decision: { decision: "suggest", names: ["ingredient"] },
              },
            ],
          }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 3: structure for the story (reader_text) test.
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            title: "Extracted recipe",
            language: "en",
            servings: null,
            notes: null,
            ingredients: [{ rawText: "1 ingredient" }],
            steps: [{ text: "Cook it." }],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 4: parse_ingredients for the story test (en, 1 line).
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            lines: [
              {
                quantityMin: 1,
                quantityMax: null,
                unitRaw: null,
                food: "ingredient",
                prepNote: null,
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 5: match_foods suggestion batch for story test.
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({
            decisions: [
              {
                line: 1,
                decision: { decision: "suggest", names: ["ingredient"] },
              },
            ],
          }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 5: structure for the bodyless test.
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            title: "Chili sin carne",
            language: "pl",
            servings: null,
            notes: null,
            ingredients: [{ rawText: "1 szklanka czerwonej fasoli" }],
            steps: [{ text: "Podsmaż cebulę i czosnek." }],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 6: parse_ingredients for the bodyless test (pl, 1 line).
      {
        kind: "chat",
        request: { model: "fixture-extraction", messages: [] },
        response: {
          content: JSON.stringify({
            lines: [
              {
                quantityMin: 1,
                quantityMax: null,
                unitRaw: "szklanka",
                food: "fasola",
                prepNote: null,
              },
            ],
          }),
          model: "fixture-extraction",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
      // 7: match_foods suggestion batch for the bodyless test.
      {
        kind: "chat",
        request: { model: "fixture-cheap", messages: [] },
        response: {
          content: JSON.stringify({
            decisions: [
              { line: 1, decision: { decision: "suggest", names: ["fasola"] } },
            ],
          }),
          model: "fixture-cheap",
          promptTokens: 1,
          completionTokens: 1,
        },
      },
    ]),
  );

  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/wp") {
      res.writeHead(302, { location: "/wp-final" });
      res.end();
      return;
    }
    if (url === "/wp-final") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        `<html><head><title>Bigos</title><script type="application/ld+json">${WP_RECIPE_JSONLD_WITH_IMAGES()}</script></head><body><h1>Bigos staropolski</h1></body></html>`,
      );
      return;
    }
    if (url === "/ragged") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(
        `<html><head><script type="application/ld+json">${RAGGED_JSONLD}</script></head><body></body></html>`,
      );
      return;
    }
    if (url === "/story") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(STORY_PAGE);
      return;
    }
    if (url === "/bodyless") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(BODYLESS_MICRODATA_PAGE);
      return;
    }
    if (url === "/missing") {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("not found");
      return;
    }
    if (url === "/img1.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end(JPEG_BYTES);
      return;
    }
    if (url === "/img2.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end(JPEG_BYTES_2);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;

  runner = await run({
    pgPool: pool,
    concurrency: 2,
    pollInterval: 100,
    noHandleSignals: true,
    taskList: jobs.taskList(),
  });

  // A dedicated LISTEN connection (never from the shared pool — the same
  // constraint the API's bridge obeys) captures job_status events the
  // worker publishes inside its task transactions. Regression: fail-fast
  // used to write the failed row with a raw UPDATE that skipped the event,
  // leaving the inbox stale until a manual refresh.
  const { EVENT_CHANNEL } = await import("../../src/notifications/bus.js");
  listener = new Client({ connectionString: process.env.DATABASE_URL });
  await listener.connect();
  await listener.query(`LISTEN ${EVENT_CHANNEL}`);
  listener.on("notification", (msg) => {
    if (msg.channel !== EVENT_CHANNEL || msg.payload === undefined) return;
    try {
      received.push(JSON.parse(msg.payload) as WireEvent);
    } catch {
      // Ignore malformed wire payloads in tests.
    }
  });
}, 240_000);

afterAll(async () => {
  await listener.end();
  await runner.stop().catch(() => {});
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
  await pool.end();
  await container.stop();
}, 60_000);

describe("imports.fetch — jsonld_clean (acceptance)", () => {
  it("maps a WP Recipe Maker page deterministically: sources row + raw structured data + mapped draft + downloaded images, zero LLM, chains onward", async () => {
    const job = await enqueueUrlJob(`${baseUrl}/wp`);

    await waitFor(
      "clean job to finish the pipeline at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const row = await readJob(job.id);
    expect(row).toMatchObject({
      status: "needs_review",
      step: "dedupe",
      attempts: 1,
      // The extraction path is recorded on the job for eval attribution.
      extractionPath: "jsonld_clean",
    });

    const source = await readSource(job.id);
    expect(source).toBeDefined();
    expect(source!.kind).toBe("web");
    // The final URL after the 302 — not the captured URL.
    expect(source!.url).toBe(`${baseUrl}/wp-final`);
    // content_sha256 of the raw HTML.
    expect(source!.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    // RAW structured data is stored verbatim (eval corpus input).
    const raw = source!.structuredData as Record<string, unknown>;
    expect(raw.name).toBe("Bigos staropolski");
    expect(raw.recipeIngredient).toHaveLength(3);
    // The deterministic mapped draft (structure step is skipped for it).
    expect(source!.mappedData).toMatchObject({
      title: "Bigos staropolski",
      servings: 4,
      language: "pl",
      notes: "Klasyczny polski bigos.",
      ingredients: ["500 g kapusty kiszonej", "300 g kiełbasy", "1 cebula"],
      steps: [
        "Poszatkuj kapustę.",
        "Podsmaż kiełbasę i cebulę.",
        "Duś wszystko razem 2 godziny.",
      ],
    });
    // No reader text on the clean path.
    expect(source!.readerText).toBeNull();

    // Images: 2 downloadable (the 3rd 404s and is skipped, not fatal).
    const images = await db
      .select()
      .from(schema.sourceImages)
      .where(eq(schema.sourceImages.sourceId, source!.id))
      .orderBy(schema.sourceImages.position);
    expect(images).toHaveLength(2);
    expect(images[0]!.position).toBe(0);
    expect(images[1]!.position).toBe(1);
    const blobs = await db
      .select()
      .from(schema.blobs)
      .where(
        inArray(
          schema.blobs.id,
          images.map((i) => i.blobId),
        ),
      );
    expect(blobs).toHaveLength(2);
    expect(blobs.every((b) => b.mime === "image/jpeg")).toBe(true);
    expect(blobs.every((b) => b.size === JPEG_BYTES.length)).toBe(true);
  }, 90_000);

  it("jsonld_ragged: stores the raw blob without a mapped draft, chains onward", async () => {
    const job = await enqueueUrlJob(`${baseUrl}/ragged`);

    await waitFor(
      "ragged job to finish at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const source = await readSource(job.id);
    expect(source).toBeDefined();
    expect(source!.structuredData).toBeDefined();
    expect(source!.mappedData).toBeNull();
    expect(source!.readerText).toBeNull();
    expect((await readJob(job.id)).extractionPath).toBe("jsonld_ragged");
  }, 60_000);

  it("reader_text: a story blog with no structured data stores readable text (boilerplate stripped)", async () => {
    const job = await enqueueUrlJob(`${baseUrl}/story`);

    await waitFor(
      "story job to finish at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    const source = await readSource(job.id);
    expect(source).toBeDefined();
    expect(source!.structuredData).toBeNull();
    expect(source!.mappedData).toBeNull();
    expect(source!.readerText).toContain("1 kg sauerkraut");
    expect(source!.readerText).toContain(
      "Simmer everything together for two hours.",
    );
    // Boilerplate stripped by readability.
    expect(source!.readerText).not.toContain("Popular posts");
    expect(source!.readerText).not.toContain("User123");
    expect(source!.readerText).not.toContain("privacy policy");
    expect((await readJob(job.id)).extractionPath).toBe("reader_text");
  }, 60_000);
});

describe("imports.fetch — failure mapping (2dn.2 step 6)", () => {
  it("a 404 page fails the job fast with the pageUnavailable message and attempts stays 1", async () => {
    const job = await enqueueUrlJob(`${baseUrl}/missing`);

    await waitFor(
      "404 job to be failed",
      async () => (await readJob(job.id)).status === "failed",
    );

    const row = await readJob(job.id);
    expect(row.attempts).toBe(1);
    const message = JSON.parse(row.lastError!) as {
      key: string;
      params?: Record<string, unknown>;
    };
    expect(message.key).toBe("inbox:error.pageUnavailable");
    expect(message.params).toEqual({ status: 404 });
    // No sources row was written for the failed fetch.
    expect(await readSource(job.id)).toBeUndefined();

    // Regression (live inbox): the fail-fast row write MUST publish the
    // job_status event the frontend renders — a raw UPDATE here would leave
    // the inbox stale until a manual refresh.
    await waitFor("job_status(failed) event on the wire", async () =>
      jobStatusEvents(job.id).some((w) => w.event.status === "failed"),
    );
    const last = jobStatusEvents(job.id).find(
      (w) => w.event.status === "failed",
    );
    expect(last?.event).toMatchObject({
      type: "job_status",
      jobId: job.id,
      status: "failed",
      step: "fetch",
    });
  }, 60_000);

  it("a LEGACY image row (pre-2dn.9, step fetch) chains to vision_extract — never a keyless permanent error", async () => {
    const user = await uniqueUser();
    const job = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(schema.importJobs)
        .values({
          createdByUserId: user.id,
          inputKind: "image",
          inputRef: "photo.jpg",
          step: "fetch",
        })
        .returning();
      await jobs.enqueue(tx, "imports.fetch", { importJobId: row!.id });
      return row!;
    });

    // The fetch step forwards the job to vision_extract; MODEL_VISION is
    // unset in this file, so the vision step then fails fast with ITS
    // user-readable message — which is exactly what a retry of a pre-2dn.9
    // image job must see (not "The import failed." with raw English text).
    await waitFor(
      "legacy image job to fail at the vision step",
      async () => (await readJob(job.id)).status === "failed",
    );

    const row = await readJob(job.id);
    expect(row.attempts).toBe(1);
    expect(row.step).toBe("vision_extract");
    const message = JSON.parse(row.lastError!) as { key: string };
    expect(message.key).toBe("inbox:error.visionModelNotConfigured");
  }, 60_000);
});

describe("imports.fetch — body-less recipe node (jadlonomia-style themes)", () => {
  it("a recipe node without ingredients AND instructions falls back to reader text instead of the ragged path", async () => {
    const job = await enqueueUrlJob(`${baseUrl}/bodyless`);

    await waitFor(
      "bodyless job to finish at needs_review",
      async () => (await readJob(job.id)).status === "needs_review",
    );

    // Regression: the near-empty microdata node must not be sent ALONE as
    // ragged JSON-LD. Its DOM scope still identifies the unmarked body that
    // Readability omitted, and its metadata remains useful provenance.
    const row = await readJob(job.id);
    expect(row.extractionPath).toBe("reader_text");
    expect(row.attempts).toBe(1);

    const source = await readSource(job.id);
    expect(source).toBeDefined();
    expect(source!.structuredData).toMatchObject({
      name: "Chili sin carne",
      prepTime: "180M",
    });
    expect(source!.mappedData).toBeNull();
    expect(source!.readerText).toContain("## Składniki");
    expect(source!.readerText).toContain("- 1 szklanka czerwonej fasoli");
    expect(source!.readerText).toContain("## Przygotowanie");
    expect(source!.readerText).toContain("1. Podsmaż cebulę i czosnek.");
    expect(
      source!.readerText!.match(/1 szklanka czerwonej fasoli/g),
    ).toHaveLength(1);
    expect(source!.readerText).not.toContain("Drukuj przepis");
    expect(source!.readerText).not.toContain("Dodaj więcej soli");
  }, 60_000);
});
