import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  downloadImage,
  fetchPage,
  MAX_PAGE_BYTES,
} from "../../../src/domain/import/fetch-page.js";
import {
  PermanentError,
  TransientError,
  IMPORT_ERROR_KEYS,
} from "../../../src/jobs/retry.js";

/** Minimal valid JPEG (magic bytes only — file-type sniffs the header). */
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);

const PAGE = "<html><body><h1>ok</h1></body></html>";

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/page") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(PAGE);
      return;
    }
    if (url === "/redirect") {
      res.writeHead(302, { location: "/page" });
      res.end();
      return;
    }
    if (url === "/loop") {
      res.writeHead(302, { location: "/loop" });
      res.end();
      return;
    }
    if (url === "/missing") {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("not found");
      return;
    }
    if (url === "/error") {
      res.writeHead(500, { "content-type": "text/html" });
      res.end("boom");
      return;
    }
    if (url === "/huge") {
      res.writeHead(200, { "content-type": "text/html" });
      // Stream more than the cap; the client must abort mid-body.
      res.write("x".repeat(64 * 1024));
      setTimeout(() => res.end("y".repeat(MAX_PAGE_BYTES)), 5);
      return;
    }
    if (url === "/img.jpg") {
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end(JPEG_BYTES);
      return;
    }
    if (url === "/img-huge.jpg") {
      // Over the 25 MB upload cap — downloadImage must return null, not
      // throw the size-limit PermanentError.
      res.writeHead(200, { "content-type": "image/jpeg" });
      res.end(Buffer.alloc(26 * 1024 * 1024, 1));
      return;
    }
    if (url === "/img-missing.jpg") {
      res.writeHead(404);
      res.end();
      return;
    }
    if (url === "/not-an-image") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>not an image</html>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("no port");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe("fetchPage", () => {
  it("fetches a page and reports the final URL after redirects", async () => {
    const page = await fetchPage(`${baseUrl}/redirect`, {
      allowPrivateNetwork: true,
    });
    expect(page.html).toContain("<h1>ok</h1>");
    expect(page.finalUrl).toBe(`${baseUrl}/page`);
    expect(page.status).toBe(200);
  });

  it("maps 404 to a permanent error naming the status (2dn.2 step 6)", async () => {
    const err = await fetchPage(`${baseUrl}/missing`, {
      allowPrivateNetwork: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as PermanentError).userMessage).toMatchObject({
      key: IMPORT_ERROR_KEYS.pageUnavailable,
      params: { status: 404 },
    });
  });

  it("maps 5xx to a transient error (retried with backoff)", async () => {
    const err = await fetchPage(`${baseUrl}/error`, {
      allowPrivateNetwork: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(TransientError);
  });

  it("fails a redirect loop as transient", async () => {
    const err = await fetchPage(`${baseUrl}/loop`, {
      allowPrivateNetwork: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(TransientError);
  });

  it("refuses an oversize body as permanent (pageTooLarge)", async () => {
    const err = await fetchPage(`${baseUrl}/huge`, {
      allowPrivateNetwork: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as PermanentError).userMessage?.key).toBe(
      IMPORT_ERROR_KEYS.pageTooLarge,
    );
  });

  it("refuses a private address by default (SSRF pre-check)", async () => {
    const err = await fetchPage(`${baseUrl}/page`).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
    expect((err as PermanentError).userMessage?.key).toBe(
      IMPORT_ERROR_KEYS.addressNotAllowed,
    );
  });

  it("maps a DNS resolution failure to a transient error (documented contract)", async () => {
    // .invalid is RFC 2606's guaranteed-nonexistent TLD: the lookup fails
    // with ENOTFOUND (fast) whether or not the test host has network.
    const err = await fetchPage("http://nonexistent.invalid/recipe").catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(TransientError);
  }, 15_000);

  it("refuses non-http(s) protocols even with the private-network flag", async () => {
    const err = await fetchPage("file:///etc/passwd", {
      allowPrivateNetwork: true,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(PermanentError);
  });
});

describe("downloadImage", () => {
  it("downloads an image and reports its sniffed mime", async () => {
    const image = await downloadImage(`${baseUrl}/img.jpg`, {
      allowPrivateNetwork: true,
    });
    expect(image?.mime).toBe("image/jpeg");
    expect(image?.buffer.equals(JPEG_BYTES)).toBe(true);
  });

  it("returns null for a missing image (404) instead of throwing", async () => {
    const image = await downloadImage(`${baseUrl}/img-missing.jpg`, {
      allowPrivateNetwork: true,
    });
    expect(image).toBeNull();
  });

  it("returns null for bytes that are not an allowed image", async () => {
    const image = await downloadImage(`${baseUrl}/not-an-image`, {
      allowPrivateNetwork: true,
    });
    expect(image).toBeNull();
  });

  it("returns null for an oversize image instead of throwing (size-limit contract)", async () => {
    const image = await downloadImage(`${baseUrl}/img-huge.jpg`, {
      allowPrivateNetwork: true,
    });
    expect(image).toBeNull();
  });
});
