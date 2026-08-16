import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import cookie from "@fastify/cookie";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  enqueuedForJob,
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

/**
 * Blob HTTP routes end-to-end (raz.11): POST /api/upload (multipart,
 * magic-byte validation, 25 MB cap), GET /api/blobs/:id (authorised, cached,
 * Range-aware) and GET /api/blobs/:id/thumb. Driven through the real Fastify
 * wire protocol (inject), on the shared harness container (raz.27).
 *
 * Acceptance: upload twice → one blobs row; .exe as .jpg rejected; no auth →
 * 401; with auth the response sha256 matches the stored row.
 */

const COOKIE_NAME = "test_session";

useRollback();

let db: Db;
let app: FastifyInstance;
let store: import("../../src/storage/blob-store.js").BlobStore;
let root: string;
let createSession: (userId: string) => Promise<{ token: string }>;

// Minimal-but-real magic bytes for the sniffing checks (file-type only looks
// at the header, but keep them well-formed).
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000d49444154789c62000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const JPEG = Buffer.from(
  "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c" +
    "140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27" +
    "3e3d36323c2e333432ffc0000b080001000101011100ffc4001f000001050101010101010000000000" +
    "0000000102030405060708090a0bffc400b5100002010303020403050504040000017d010203000411" +
    "05122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a252627" +
    "28292a3435363738393a434445464748494a535455565758595a636465666768696a73747576777879" +
    "7a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6" +
    "c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffda000801010000" +
    "3f00d2cf20ffd9",
  "hex",
);
const EXE = Buffer.from(
  "4d5a90000300000004000000ffff0000b8000000000000004000000000000000",
  "hex",
);
const MP4 = Buffer.from(
  "000000186674797069736f6d0000020069736f6d69736f32617663316d7064",
  "hex",
);
const HEIC = Buffer.from("0000001866747970686569630000000068656963", "hex");

// Byte-distinct variants of the same format (identical files in ONE request
// race the sha256-dedupe 23505 path, which the harness cannot survive on its
// single connection — see the harness-single-conn-failing-statement note).
// file-type only reads the header, so trailing bytes keep the sniff valid.
const PNG_B = Buffer.concat([PNG, Buffer.from([0x01])]);
const MP4_B = Buffer.concat([MP4, Buffer.from([0x01])]);

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

/** Queued graphile jobs for a task whose payload names this import job
 * (shared helper — payload lives in _private_jobs, task name in
 * _private_tasks; the public jobs view is a join of the two). */

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { SESSION_COOKIE_NAME: COOKIE_NAME } }));
  root = mkdtempSync(path.join(tmpdir(), "breadcrumb-http-blobs-"));
  const sessions = await import("../../src/domain/auth/sessions.js");
  createSession = sessions.createSession;

  // The upload route now enqueues the fetch task through graphile-worker
  // (2dn.1) — install its schema and register the import pipeline tasks so
  // the enqueue-by-name finds its task in the registry (shared helper).
  await installGraphileWorkerSchema();
  await registerImportTasks();

  const { blobRoutes } = await import("../../src/http/blobs.js");
  const { createBlobStore } = await import("../../src/storage/index.js");
  store = await createBlobStore(db, { backend: "fs", fsRoot: root });

  app = Fastify();
  await app.register(cookie);
  await app.register(blobRoutes, { store });
}, 180_000);

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const BOUNDARY = "----breadcrumb-test-boundary";

function multipartBody(
  data: Buffer,
  filename: string,
  contentType: string,
): Buffer {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\n` +
        `Content-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: ${contentType}\r\n\r\n`,
    ),
    data,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

/** Multipart body with several file parts (multi-photo capture, 2dn.10). */
function multipartBodyMany(
  parts: { data: Buffer; filename: string; contentType: string }[],
): Buffer {
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(
      Buffer.from(
        `--${BOUNDARY}\r\n` +
          `Content-Disposition: form-data; name="file"; filename="${part.filename}"\r\n` +
          `Content-Type: ${part.contentType}\r\n\r\n`,
      ),
      part.data,
      Buffer.from(`\r\n`),
    );
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

function upload(
  data: Buffer,
  filename: string,
  contentType: string,
  cookieHeader?: string,
  token?: string,
) {
  return app.inject({
    method: "POST",
    url: "/api/upload",
    payload: multipartBody(data, filename, contentType),
    headers: {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
}

async function insertUser(email: string, password = "correct-horse-battery") {
  const { hashPassword } = await import("../../src/domain/auth/passwords.js");
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: await hashPassword(password),
      displayName: email.split("@")[0],
      disabledAt: null,
    })
    .returning({ id: schema.users.id });
  return user.id;
}

/** Uploads a PNG and returns { importJobId, blobId, sha256 } via db lookups. */
async function uploadPng(
  cookieHeader: string,
  bytes = PNG,
  filename = "photo.png",
  contentType = "image/png",
) {
  const res = await upload(bytes, filename, contentType, cookieHeader);
  expect(res.statusCode).toBe(201);
  const { importJobId } = res.json() as { importJobId: string };
  const [job] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, importJobId));
  expect(job).toBeDefined();
  const [blob] = await db
    .select()
    .from(schema.blobs)
    .where(eq(schema.blobs.id, job.blobId!));
  return { importJobId, blobId: job.blobId!, sha256: blob.sha256, blob };
}

describe("POST /api/upload (raz.11)", () => {
  it("requires auth: 401 without a session or token", async () => {
    const res = await upload(PNG, "photo.png", "image/png");
    expect(res.statusCode).toBe(401);
  });

  it("stores the file, records import_jobs with the client filename, and returns the job id", async () => {
    const userId = await insertUser("uploader@example.com");
    const { token } = await createSession(userId);

    const res = await upload(
      PNG,
      "photo.png",
      "image/png",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(201);
    const { importJobId } = res.json() as { importJobId: string };

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJobId));
    expect(job).toMatchObject({
      createdByUserId: userId,
      inputKind: "image",
      inputRef: "photo.png", // display only — never trusted for content
      status: "queued",
      step: "vision_extract", // the task queued below (vision transcription)
    });

    const [blob] = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.id, job.blobId!));
    expect(blob).toMatchObject({
      sha256: sha256Hex(PNG),
      size: PNG.length,
      mime: "image/png",
    });
  });

  it("stores recipe image blobs without creating an import job", async () => {
    const userId = await insertUser("recipe-image@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "POST",
      url: "/api/upload?purpose=recipe-image",
      payload: multipartBodyMany([
        { data: PNG, filename: "hero.png", contentType: "image/png" },
        { data: JPEG, filename: "gallery.jpg", contentType: "image/jpeg" },
      ]),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });

    expect(res.statusCode, `body: ${res.body}`).toBe(201);
    const { blobIds } = res.json() as { blobIds: string[] };
    expect(blobIds).toHaveLength(2);
    const jobs = await db
      .select({ id: schema.importJobs.id })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.createdByUserId, userId));
    expect(jobs).toHaveLength(0);
    const stored = await db
      .select({ id: schema.blobs.id })
      .from(schema.blobs)
      .where(eq(schema.blobs.id, blobIds[0]!));
    expect(stored).toHaveLength(1);
  });

  it("queues the vision_extract task for an image import (acceptance: blob_id + vision_extract enqueued)", async () => {
    const userId = await insertUser("queue@example.com");
    const { token } = await createSession(userId);

    const res = await upload(
      PNG,
      "vision.png",
      "image/png",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(201);
    const { importJobId } = res.json() as { importJobId: string };

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJobId));
    expect(job.blobId).not.toBeNull();
    // Image captures start at imports.vision_extract (2dn.9) — the step
    // column holds the same identifier the task name carries.
    expect(
      await enqueuedForJob(db, "imports.vision_extract", importJobId),
    ).toBe(1);
  });

  it("accepts a capture-scoped API token instead of a session", async () => {
    const userId = await insertUser("token-user@example.com");
    const apiToken = randomBytes(32).toString("base64url");
    const { sha256Hex: hash } =
      await import("../../src/domain/auth/sessions.js");
    await db.insert(schema.apiTokens).values({
      userId,
      tokenHash: hash(apiToken),
      name: "extension",
      scope: "capture",
    });

    const res = await upload(
      PNG,
      "token.png",
      "image/png",
      undefined,
      apiToken,
    );
    expect(res.statusCode).toBe(201);
  });

  it("uploading the same file twice creates one blobs row and two jobs", async () => {
    const userId = await insertUser("dedupe@example.com");
    const { token } = await createSession(userId);
    const cookieHeader = `${COOKIE_NAME}=${token}`;

    const first = await uploadPng(cookieHeader);
    const second = await uploadPng(cookieHeader);

    expect(first.blobId).toBe(second.blobId);
    const rows = await db
      .select()
      .from(schema.blobs)
      .where(eq(schema.blobs.sha256, first.sha256));
    expect(rows).toHaveLength(1);
  });

  it("rejects a file whose magic bytes do not match the declared type (.exe as .jpg)", async () => {
    const userId = await insertUser("evil@example.com");
    const { token } = await createSession(userId);

    const res = await upload(
      EXE,
      "innocent.jpg",
      "image/jpeg",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(400);
    expect(String(res.body)).toContain("content type");
  });

  it("rejects a declared type outside the allowed set", async () => {
    const userId = await insertUser("plaintext@example.com");
    const { token } = await createSession(userId);

    const res = await upload(
      Buffer.from("hello, world"),
      "note.txt",
      "text/plain",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(400);
  });

  it("creates ONE job carrying every photo of a multi-file upload (2dn.10 acceptance)", async () => {
    const userId = await insertUser("multi@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "POST",
      url: "/api/upload?translate=0",
      payload: multipartBodyMany([
        { data: PNG, filename: "page-1.png", contentType: "image/png" },
        { data: JPEG, filename: "page-2.jpg", contentType: "image/jpeg" },
        { data: PNG_B, filename: "page-3.png", contentType: "image/png" },
      ]),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });
    expect(res.statusCode, `body: ${res.body}`).toBe(201);
    const { importJobId } = res.json() as { importJobId: string };

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJobId));
    expect(job).toMatchObject({
      inputKind: "image",
      inputRef: "page-1.png",
      status: "queued",
      step: "vision_extract",
      // the capture translate toggle rides ?translate= (2dn.10)
      translate: false,
    });

    // Exactly one job row, three blob rows, three join rows in page order;
    // blob_id stays the primary (first) blob.
    const jobs = await db
      .select({ id: schema.importJobs.id })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.createdByUserId, userId));
    expect(jobs).toHaveLength(1);

    const joins = await db
      .select()
      .from(schema.importJobBlobs)
      .where(eq(schema.importJobBlobs.importJobId, importJobId))
      .orderBy(schema.importJobBlobs.position);
    expect(joins).toHaveLength(3);
    expect(joins.map((j) => j.position)).toEqual([0, 1, 2]);
    expect(joins[0].blobId).toBe(job.blobId);

    const blobsByJoin = await Promise.all(
      joins.map((j) =>
        db
          .select({ id: schema.blobs.id, mime: schema.blobs.mime })
          .from(schema.blobs)
          .where(eq(schema.blobs.id, j.blobId)),
      ),
    );
    expect(blobsByJoin.map(([b]) => b!.mime)).toEqual([
      "image/png",
      "image/jpeg",
      "image/png",
    ]);
    // The vision_extract task is enqueued once for the whole batch.
    expect(
      await enqueuedForJob(db, "imports.vision_extract", importJobId),
    ).toBe(1);
  });

  it("rejects the whole multi-file request when ANY part is invalid — no job, no blobs", async () => {
    const userId = await insertUser("multi-bad@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "POST",
      url: "/api/upload",
      payload: multipartBodyMany([
        { data: PNG, filename: "good.png", contentType: "image/png" },
        { data: EXE, filename: "evil.jpg", contentType: "image/jpeg" },
      ]),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });
    expect(res.statusCode).toBe(400);

    const jobs = await db
      .select({ id: schema.importJobs.id })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.createdByUserId, userId));
    expect(jobs).toHaveLength(0);
    const blobRows = await db.select().from(schema.blobs);
    // The pre-validation pass rejects before ANY store.put — the good
    // photo's bytes must not leak into the blob store either.
    expect(blobRows).toHaveLength(0);
  });

  it("refuses a MIXED image+video multi-file request before anything is stored", async () => {
    const userId = await insertUser("multi-mixed@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "POST",
      url: "/api/upload",
      payload: multipartBodyMany([
        { data: PNG, filename: "page.png", contentType: "image/png" },
        { data: MP4, filename: "clip.mp4", contentType: "video/mp4" },
      ]),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });
    expect(res.statusCode, `body: ${res.body}`).toBe(400);
    expect(String(res.body)).toContain("mix");

    // The valid image's bytes must not be stored on a job that is doomed to
    // fail fast as video (no job, no blobs, no join rows).
    const jobs = await db
      .select({ id: schema.importJobs.id })
      .from(schema.importJobs)
      .where(eq(schema.importJobs.createdByUserId, userId));
    expect(jobs).toHaveLength(0);
    const blobRows = await db.select().from(schema.blobs);
    expect(blobRows).toHaveLength(0);
  });

  it("multiple videos in one request behave like one video: accepted, stored, failed fast", async () => {
    const userId = await insertUser("multi-video@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "POST",
      url: "/api/upload",
      payload: multipartBodyMany([
        { data: MP4, filename: "a.mp4", contentType: "video/mp4" },
        { data: MP4_B, filename: "b.mp4", contentType: "video/mp4" },
      ]),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });
    expect(res.statusCode, `body: ${res.body}`).toBe(201);
    const { importJobId } = res.json() as { importJobId: string };

    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJobId));
    expect(job).toMatchObject({
      inputKind: "video",
      status: "failed",
      step: null,
    });
    const joins = await db
      .select()
      .from(schema.importJobBlobs)
      .where(eq(schema.importJobBlobs.importJobId, importJobId));
    expect(joins).toHaveLength(2);
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("rejects files over the 25 MB limit with 413", async () => {
    const userId = await insertUser("huge@example.com");
    const { token } = await createSession(userId);

    // A fake-but-valid header: an over-limit png would be rejected at the
    // magic-byte stage, so start from a real png and pad it — the size limit
    // fires before the sniff check.
    const oversized = Buffer.concat([PNG, randomBytes(25 * 1024 * 1024)]);
    const res = await upload(
      oversized,
      "huge.png",
      "image/png",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(413);
  });

  it("records video uploads with inputKind video, fails them fast, and enqueues nothing", async () => {
    const userId = await insertUser("video@example.com");
    const { token } = await createSession(userId);

    const res = await upload(
      MP4,
      "clip.mp4",
      "video/mp4",
      `${COOKIE_NAME}=${token}`,
    );
    expect(res.statusCode).toBe(201);
    const { importJobId } = res.json() as { importJobId: string };
    const [job] = await db
      .select()
      .from(schema.importJobs)
      .where(eq(schema.importJobs.id, importJobId));
    expect(job.inputKind).toBe("video");
    // Accepted and stored, but the pipeline cannot process video yet: the
    // row is failed immediately with a clear message, and no task is ever
    // queued for it (2dn.1).
    expect(job.status).toBe("failed");
    expect(JSON.parse(job.lastError!)).toMatchObject({
      key: "inbox:error.videoUnavailable",
    });
    expect(await enqueuedForJob(db, "imports.fetch", importJobId)).toBe(0);
  });

  it("500s with a curated body when the job-row insert surprises (no internal leak)", async () => {
    // The pre-refactor upload guard replied 500 with a curated JSON body;
    // the shared ingest write must keep that shape instead of leaking an
    // internal message through Fastify's default error handler.
    const { AppError } = await import("../../src/errors.js");
    const { blobRoutes } = await import("../../src/http/blobs.js");
    const stubApp = Fastify();
    await stubApp.register(cookie);
    await stubApp.register(blobRoutes, {
      store,
      createJob: async () => {
        throw new AppError("INTERNAL", "failed to create import job");
      },
    });

    const userId = await insertUser("surprise@example.com");
    const { token } = await createSession(userId);
    const res = await stubApp.inject({
      method: "POST",
      url: "/api/upload",
      payload: multipartBody(PNG, "photo.png", "image/png"),
      headers: {
        "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
        cookie: `${COOKIE_NAME}=${token}`,
      },
    });

    expect(res.statusCode, `body: ${res.body}`).toBe(500);
    expect(res.json()).toEqual({ error: "failed to create import job" });
    await stubApp.close();
  });
});

describe("GET /api/blobs/:id (raz.11)", () => {
  it("requires auth: 401 without a session", async () => {
    const res = await app.inject({ method: "GET", url: "/api/blobs/some-id" });
    expect(res.statusCode).toBe(401);
  });

  it("streams the exact bytes with immutable cache headers", async () => {
    const userId = await insertUser("reader@example.com");
    const { token } = await createSession(userId);
    const cookieHeader = `${COOKIE_NAME}=${token}`;
    const { blobId, sha256 } = await uploadPng(
      cookieHeader,
      JPEG,
      "photo.jpg",
      "image/jpeg",
    );

    const res = await app.inject({
      method: "GET",
      url: `/api/blobs/${blobId}`,
      headers: { cookie: cookieHeader },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/jpeg");
    expect(res.headers["cache-control"]).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(sha256Hex(res.rawPayload)).toBe(sha256);
  });

  it("supports Range requests with a 206 partial response", async () => {
    const userId = await insertUser("range@example.com");
    const { token } = await createSession(userId);
    const cookieHeader = `${COOKIE_NAME}=${token}`;
    const { blobId } = await uploadPng(
      cookieHeader,
      JPEG,
      "photo.jpg",
      "image/jpeg",
    );

    const res = await app.inject({
      method: "GET",
      url: `/api/blobs/${blobId}`,
      headers: { cookie: cookieHeader, range: "bytes=0-99" },
    });

    expect(res.statusCode).toBe(206);
    expect(res.headers["content-range"]).toBe(`bytes 0-99/${JPEG.length}`);
    expect(res.rawPayload.length).toBe(100);
    expect(res.rawPayload.equals(JPEG.subarray(0, 100))).toBe(true);
  });

  it("404s for an unknown blob id", async () => {
    const userId = await insertUser("ghost-reader@example.com");
    const { token } = await createSession(userId);

    const res = await app.inject({
      method: "GET",
      url: "/api/blobs/00000000-0000-0000-0000-000000000000",
      headers: { cookie: `${COOKIE_NAME}=${token}` },
    });
    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/blobs/:id/thumb (raz.11)", () => {
  it("404s (not redirects) when the blob has no thumbnail", async () => {
    const userId = await insertUser("thumbless@example.com");
    const { token } = await createSession(userId);
    const cookieHeader = `${COOKIE_NAME}=${token}`;
    const { blobId } = await uploadPng(cookieHeader);

    const res = await app.inject({
      method: "GET",
      url: `/api/blobs/${blobId}/thumb`,
      headers: { cookie: cookieHeader },
    });
    expect(res.statusCode).toBe(404);
  });

  it("serves the thumb_key bytes when present", async () => {
    const userId = await insertUser("thumb@example.com");
    const { token } = await createSession(userId);
    const cookieHeader = `${COOKIE_NAME}=${token}`;
    const full = await uploadPng(cookieHeader, JPEG, "photo.jpg", "image/jpeg");
    const thumb = await uploadPng(cookieHeader, PNG);

    await db
      .update(schema.blobs)
      .set({ thumbKey: thumb.blob.backendKey })
      .where(eq(schema.blobs.id, full.blobId));

    const res = await app.inject({
      method: "GET",
      url: `/api/blobs/${full.blobId}/thumb`,
      headers: { cookie: cookieHeader },
    });
    expect(res.statusCode).toBe(200);
    // The thumbnail is its own blob (raz.15 sharp job): headers must
    // describe the THUMB bytes, not the original's size/mime.
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-length"]).toBe(String(PNG.length));
    expect(res.headers["cache-control"]).toBe(
      "private, max-age=31536000, immutable",
    );
    expect(sha256Hex(res.rawPayload)).toBe(thumb.sha256);
  });

  it("requires auth like the full blob", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/api/blobs/some-id/thumb",
    });
    expect(res.statusCode).toBe(401);
  });
});
