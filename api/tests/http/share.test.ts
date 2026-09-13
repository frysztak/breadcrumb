import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import cookie from "@fastify/cookie";
import { eq } from "drizzle-orm";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import * as schema from "../../src/db/schema/index.js";
import { useRollback, useTestDb, type Db } from "../harness/db.js";
import {
  installGraphileWorkerSchema,
  registerImportTasks,
} from "../harness/queue.js";

/**
 * PWA share target route end-to-end (2dn.15): POST /share (multipart) with
 * the manifest's params — files (image/*), url, title, text — creates an
 * import job and 303-redirects to the ack screen; ?respond=json serves the
 * service-worker forwarding mode. Driven through the real Fastify wire
 * protocol (inject).
 */

const COOKIE_NAME = "test_session";

useRollback();

let db: Db;
let app: FastifyInstance;
let store: import("../../src/storage/blob-store.js").BlobStore;
let root: string;
let createSession: (userId: string) => Promise<{ token: string }>;

// Minimal-but-real magic bytes for the sniffing checks (same fixture as
// blobs.test.ts).
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
    "0000000d49444154789c62000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);
const EXE = Buffer.from(
  "4d5a90000300000004000000ffff0000b8000000000000004000000000000000",
  "hex",
);
const HEIC = readFileSync(
  new URL("../fixtures/images/thumbnail.heic", import.meta.url),
);

beforeAll(async () => {
  ({ db } = await useTestDb({ env: { SESSION_COOKIE_NAME: COOKIE_NAME } }));
  root = mkdtempSync(path.join(tmpdir(), "breadcrumb-http-share-"));
  const sessions = await import("../../src/domain/auth/sessions.js");
  createSession = sessions.createSession;

  // Ingest enqueues through graphile-worker (2dn.1) — install its schema and
  // register the import pipeline tasks (shared helper).
  await installGraphileWorkerSchema();
  await registerImportTasks();

  const { shareRoutes } = await import("../../src/http/share.js");
  const { createBlobStore } = await import("../../src/storage/index.js");
  store = await createBlobStore(db, { backend: "fs", fsRoot: root });

  app = Fastify();
  await app.register(cookie);
  await app.register(shareRoutes, { store });
}, 180_000);

afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true });
});

const BOUNDARY = "----breadcrumb-share-test-boundary";

/** Multipart body with the manifest's params: url/title/text fields and
 * "files" file parts (the share_target param name). */
function shareBody(options: {
  fields?: Record<string, string>;
  files?: { data: Buffer; filename: string; contentType: string }[];
}): Buffer {
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(options.fields ?? {})) {
    chunks.push(
      Buffer.from(
        `--${BOUNDARY}\r\n` +
          `Content-Disposition: form-data; name="${name}"\r\n\r\n` +
          `${value}\r\n`,
      ),
    );
  }
  for (const file of options.files ?? []) {
    chunks.push(
      Buffer.from(
        `--${BOUNDARY}\r\n` +
          `Content-Disposition: form-data; name="files"; filename="${file.filename}"\r\n` +
          `Content-Type: ${file.contentType}\r\n\r\n`,
      ),
      file.data,
      Buffer.from(`\r\n`),
    );
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

function share(
  body: Buffer,
  options: { cookieHeader?: string; query?: string } = {},
) {
  return app.inject({
    method: "POST",
    url: `/share${options.query ?? ""}`,
    payload: body,
    headers: {
      "content-type": `multipart/form-data; boundary=${BOUNDARY}`,
      ...(options.cookieHeader ? { cookie: options.cookieHeader } : {}),
    },
  });
}

async function insertUser(email: string, defaultTranslate = true) {
  const { hashPassword } = await import("../../src/domain/auth/passwords.js");
  const [user] = await db
    .insert(schema.users)
    .values({
      email,
      passwordHash: await hashPassword("correct-horse-battery"),
      displayName: email.split("@")[0],
      disabledAt: null,
      defaultTranslate,
    })
    .returning({ id: schema.users.id });
  return user.id;
}

let emailCounter = 0;

async function authedHeader(
  options: {
    defaultTranslate?: boolean;
  } = {},
): Promise<string> {
  const userId = await insertUser(
    `share-${emailCounter++}@test.local`,
    options.defaultTranslate,
  );
  const { token } = await createSession(userId);
  return `${COOKIE_NAME}=${token}`;
}

async function jobById(id: string) {
  const [job] = await db
    .select()
    .from(schema.importJobs)
    .where(eq(schema.importJobs.id, id));
  return job;
}

describe("POST /share (2dn.15)", () => {
  it("requires auth: 303 to /login without a session", async () => {
    const res = await share(
      shareBody({ fields: { url: "https://example.com/recipe" } }),
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/login");
  });

  it("respond=json answers 401 + JSON without a session (SW contract)", async () => {
    const res = await share(
      shareBody({ fields: { url: "https://example.com/recipe" } }),
      { query: "?respond=json" },
    );
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthenticated" });
  });

  it("respond=json answers 401 + JSON for a stale session cookie", async () => {
    const res = await share(
      shareBody({ fields: { url: "https://example.com/recipe" } }),
      {
        cookieHeader: `${COOKIE_NAME}=not-a-real-session-token`,
        query: "?respond=json",
      },
    );
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "unauthenticated" });
  });

  it("sharing a URL creates a fetch job and redirects to the ack screen", async () => {
    const res = await share(
      shareBody({
        fields: {
          url: "https://example.com/recipe",
          title: "A great recipe",
        },
      }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toMatch(/^\/share\/ack\?jobId=/);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job).toBeDefined();
    expect(job.inputKind).toBe("url");
    expect(job.step).toBe("fetch");
    expect(job.inputRef).toBe("https://example.com/recipe");
  });

  it("treats a URL delivered through the text field as a URL job", async () => {
    const instagramUrl = "https://www.instagram.com/reel/ABC123/";
    const res = await share(
      shareBody({ fields: { text: instagramUrl, title: "A reel" } }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("video");
    expect(job.step).toBe("video_fetch");
    expect(job.inputRef).toBe(instagramUrl);
    expect(job.readerText).toBeNull();
  });

  it("sharing text creates a structure job", async () => {
    const res = await share(
      shareBody({ fields: { text: "2 eggs, flour, milk" } }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("text");
    expect(job.step).toBe("structure");
    expect(job.readerText).toBe("2 eggs, flour, milk");
  });

  it("falls back to the title when a page share has no text", async () => {
    const res = await share(
      shareBody({ fields: { title: "Fluffy pancakes" } }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("text");
    expect(job.readerText).toBe("Fluffy pancakes");
  });

  it("sharing a photo creates an image job (files beat url/text)", async () => {
    const res = await share(
      shareBody({
        fields: { url: "https://example.com/ignored", text: "ignored" },
        files: [{ data: PNG, filename: "dish.png", contentType: "image/png" }],
      }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("image");
    expect(job.step).toBe("vision_extract");
    expect(job.inputRef).toBe("dish.png");
  });

  it("rejects a non-http(s) url with an ack error redirect", async () => {
    const res = await share(
      shareBody({ fields: { url: "ftp://example.com/recipe" } }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=unsupported");
  });

  it("rejects a file whose bytes do not match its mime", async () => {
    const res = await share(
      shareBody({
        files: [{ data: EXE, filename: "evil.jpg", contentType: "image/jpeg" }],
      }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=unsupported");
  });

  it("maps a shared HEIC photo to conversion guidance", async () => {
    const res = await share(
      shareBody({
        files: [
          { data: HEIC, filename: "iphone.heic", contentType: "image/heic" },
        ],
      }),
      { cookieHeader: await authedHeader() },
    );
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=heic");
  });

  it("redirects to an ack error when there is nothing to import", async () => {
    const res = await share(shareBody({ fields: {} }), {
      cookieHeader: await authedHeader(),
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=no-input");
  });

  it("caps multi-image shares at the vision limit (413 → ack error)", async () => {
    const five = Array.from({ length: 5 }, (_, i) => ({
      data: PNG,
      filename: `photo-${i}.png`,
      contentType: "image/png",
    }));
    const res = await share(shareBody({ files: five }), {
      cookieHeader: await authedHeader(),
    });
    // The multipart plugin rejects the 5th part before the handler sees it;
    // the scope error handler converts the 413 into the ack redirect.
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=too-many");
  });

  it("applies the user's sticky translate default (off → job translate=false)", async () => {
    const res = await share(
      shareBody({ fields: { url: "https://example.com/recipe" } }),
      { cookieHeader: await authedHeader({ defaultTranslate: false }) },
    );
    expect(res.statusCode).toBe(303);
    const importJobId = new URL(
      res.headers.location!,
      "http://test",
    ).searchParams.get("jobId")!;
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("url");
    expect(job.translate).toBe(false);
  });

  it("respond=json reports the size limit as 413 + JSON (SW contract)", async () => {
    // 25 MB + 1 byte: the multipart plugin's toBuffer() throws
    // RequestFileTooLargeError before any validation.
    const oversized = Buffer.concat([
      PNG,
      Buffer.alloc(25 * 1024 * 1024 + 1 - PNG.length, 0x00),
    ]);
    const res = await share(
      shareBody({
        files: [
          { data: oversized, filename: "huge.png", contentType: "image/png" },
        ],
      }),
      { cookieHeader: await authedHeader(), query: "?respond=json" },
    );
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ error: "too-large" });
  });

  it("rejects a field truncated by the size limit instead of importing it", async () => {
    // fieldSize = MAX_TEXT_BYTES: one byte over truncates and sets
    // valueTruncated — a truncated recipe must be refused, not saved.
    const longText = "x".repeat(200_001);
    const res = await share(shareBody({ fields: { text: longText } }), {
      cookieHeader: await authedHeader(),
    });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe("/share/ack?error=unsupported");
  });

  it("respond=json serves the service-worker forwarding mode", async () => {
    const res = await share(
      shareBody({ fields: { url: "https://example.com/recipe" } }),
      { cookieHeader: await authedHeader(), query: "?respond=json" },
    );
    expect(res.statusCode).toBe(200);
    const { importJobId } = res.json() as { importJobId: string };
    const job = await jobById(importJobId);
    expect(job.inputKind).toBe("url");
  });

  it("respond=json reports errors in the body instead of redirecting", async () => {
    const res = await share(shareBody({ fields: {} }), {
      cookieHeader: await authedHeader(),
      query: "?respond=json",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ error: "no-input" });
  });
});
