/**
 * The outbound HTTP layer for the fetch step (breadcrumb-2dn.2, TECH_DESIGN
 * T6). Two entry points:
 *
 *  - fetchPage(url)  — a recipe page: manual redirect loop (re-validating
 *    EVERY hop against the SSRF guard), response size cap, timeout, and
 *    failure mapping (DNS/timeouts/5xx -> TransientError; 404/403/paywall
 *    -> PermanentError naming what failed).
 *  - downloadImage(url) — a recipe image into a Buffer, under the same
 *    size/mime limits as the upload route (25 MB, magic-byte-checked).
 *    Images are best-effort: any failure returns null, never fails the job.
 *
 * Every request goes through the SSRF layers in ssrf.ts: a pre-connect
 * host check (also catches IP literals, which undici connects to without
 * its own lookup) AND a connect-time lookup injected into the undici Agent
 * (closes the DNS-rebinding gap). allowPrivateNetwork (config
 * FETCH_ALLOW_PRIVATE_NETWORK, dev/test only) disables both.
 */

import { fileTypeFromBuffer } from "file-type";
import { Agent, fetch, type Response } from "undici";

import { ALLOWED_MIME, MAX_UPLOAD_BYTES } from "../../http/blobs.js";
import {
  PermanentError,
  TransientError,
  IMPORT_ERROR_KEYS,
} from "../../jobs/retry.js";
import { assertPublicHost, makeConnectLookup } from "./ssrf.js";

export const MAX_PAGE_BYTES = 10 * 1024 * 1024; // HTML cap — a recipe page is small
export const MAX_REDIRECTS = 5;
export const REQUEST_TIMEOUT_MS = 15_000;

const USER_AGENT =
  "Mozilla/5.0 (compatible; Breadcrumb/0.1; +recipe-import; like Readability)";

export interface FetchPageResult {
  /** The final URL after redirects (stored on sources.url). */
  finalUrl: string;
  status: number;
  /** The response Content-Type header, charset included, as sent. */
  contentType: string | null;
  /** The response body decoded as UTF-8. */
  html: string;
}

export interface FetchOptions {
  /** Dev/test escape hatch (config FETCH_ALLOW_PRIVATE_NETWORK). */
  allowPrivateNetwork?: boolean;
}

// One agent per policy, created lazily: the safe agent re-checks the host at
// TCP connect time; the plain agent is the default undici behaviour.
let safeAgent: Agent | undefined;
let plainAgent: Agent | undefined;

function dispatcher(allowPrivateNetwork: boolean): Agent {
  if (allowPrivateNetwork) {
    plainAgent ??= new Agent();
    return plainAgent;
  }
  safeAgent ??= new Agent({
    connect: {
      lookup: makeConnectLookup(),
      timeout: REQUEST_TIMEOUT_MS,
    },
  });
  return safeAgent;
}

/**
 * Fetches a URL following up to MAX_REDIRECTS redirects MANUALLY so every
 * hop is re-validated (protocol + SSRF pre-check) before the next request.
 * Returns the final response with the final URL; callers own the body.
 *
 * Throws TransientError for network failures, timeouts, and redirect loops;
 * PermanentError for refused protocols/addresses and redirects to a missing
 * location. HTTP statuses are the CALLER's concern (they carry the
 * semantics: 404 vs 500).
 */
async function fetchWithRedirects(
  url: string,
  opts: FetchOptions,
): Promise<{ response: Response; finalUrl: string }> {
  const allowPrivate = opts.allowPrivateNetwork === true;
  let current = new URL(url);
  if (current.protocol !== "http:" && current.protocol !== "https:") {
    throw new PermanentError(
      `refused to fetch non-http(s) URL ${current.protocol}//`,
      { key: IMPORT_ERROR_KEYS.addressNotAllowed },
    );
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!allowPrivate) {
      // Pre-connect check: refuses literal private IPs (undici skips its
      // lookup for those) and private DNS results. The connect-time lookup
      // in the dispatcher re-checks at the socket. DNS resolution failures
      // are transient (a resolver can be flaky) — mapped here, not left to
      // fall through as raw errors (the documented contract, ssrf.ts).
      try {
        await assertPublicHost(current.hostname);
      } catch (err) {
        if (err instanceof PermanentError) throw err;
        throw toTransient(err, `DNS lookup failed for ${current.hostname}`);
      }
    }

    let response: Response;
    try {
      response = await fetch(current, {
        redirect: "manual",
        dispatcher: dispatcher(allowPrivate),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: {
          "user-agent": USER_AGENT,
          accept:
            "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
        },
      });
    } catch (err) {
      throw toTransient(err, `network error fetching ${current}`);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      // Release the connection before following.
      await response.body?.cancel().catch(() => {});
      if (location === null) {
        throw new PermanentError(
          `redirect from ${current} without a Location header`,
          {
            key: IMPORT_ERROR_KEYS.pageUnavailable,
            params: { status: response.status },
          },
        );
      }
      current = new URL(location, current);
      if (current.protocol !== "http:" && current.protocol !== "https:") {
        throw new PermanentError(
          `redirect to non-http(s) URL ${current.protocol}//`,
          { key: IMPORT_ERROR_KEYS.addressNotAllowed },
        );
      }
      continue;
    }

    return { response, finalUrl: current.toString() };
  }

  throw new TransientError(`too many redirects fetching ${url}`);
}

/** Reads a response body into a Buffer, capping at maxBytes. */
async function readBody(response: Response, maxBytes: number): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let bytes = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > 0) {
        bytes += value.byteLength;
        if (bytes > maxBytes) {
          throw new PermanentError(`response exceeded ${maxBytes} bytes`, {
            key: IMPORT_ERROR_KEYS.pageTooLarge,
          });
        }
        chunks.push(Buffer.from(value));
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, bytes);
}

/** Maps a thrown fetch/stream error to the retry policy (T6): network and
 * timeout failures are transient (DNS can be flaky, a site can be down);
 * everything permanent stays permanent. */
function toTransient(err: unknown, context: string): TransientError {
  const name = err instanceof Error ? err.name : "";
  const message =
    name === "AbortError" || name === "TimeoutError"
      ? `${context}: timed out after ${REQUEST_TIMEOUT_MS}ms`
      : `${context}: ${err instanceof Error ? err.message : String(err)}`;
  return new TransientError(message);
}

/**
 * Fetches a recipe page. Failure mapping (2dn.2 step 6):
 *
 *  - DNS/timeouts/network/5xx/429 -> TransientError (retried with backoff)
 *  - 404/403/401/410 and other deterministic statuses -> PermanentError
 *    with a user-readable message naming the status
 *  - body over MAX_PAGE_BYTES -> PermanentError
 */
export async function fetchPage(
  url: string,
  opts: FetchOptions = {},
): Promise<FetchPageResult> {
  const { response, finalUrl } = await fetchWithRedirects(url, opts);

  const status = response.status;
  if (status >= 200 && status < 300) {
    const html = (await readBody(response, MAX_PAGE_BYTES)).toString("utf8");
    return {
      finalUrl,
      status,
      contentType: response.headers.get("content-type"),
      html,
    };
  }
  await response.body?.cancel().catch(() => {});
  if (status === 429 || status >= 500) {
    throw new TransientError(`page ${finalUrl} returned HTTP ${status}`);
  }
  throw new PermanentError(`page ${finalUrl} returned HTTP ${status}`, {
    key: IMPORT_ERROR_KEYS.pageUnavailable,
    params: { status },
  });
}

export interface DownloadedImage {
  buffer: Buffer;
  mime: string;
  finalUrl: string;
}

/**
 * Downloads one recipe image under the upload route's limits (25 MB,
 * magic-byte-validated, image mimes only). Best-effort by contract: any
 * failure (network, redirect loop, oversize, non-image bytes) returns null
 * — a broken image must not fail an otherwise clean import; the review
 * screen shows the recipe without it.
 */
export async function downloadImage(
  url: string,
  opts: FetchOptions = {},
): Promise<DownloadedImage | null> {
  let response: Response;
  try {
    ({ response } = await fetchWithRedirects(url, opts));
  } catch (err) {
    if (err instanceof PermanentError || err instanceof TransientError) {
      // Image failures are logged by the caller; never thrown.
      return null;
    }
    throw err;
  }

  try {
    if (response.status >= 300) {
      return null; // 404/403/5xx image -> skip, not fail
    }
    const buffer = await readBody(response, MAX_UPLOAD_BYTES);
    const sniffed = await fileTypeFromBuffer(buffer);
    if (sniffed === undefined || !ALLOWED_MIME.has(sniffed.mime)) {
      return null; // not an image we store — skip
    }
    return { buffer, mime: sniffed.mime, finalUrl: response.url };
  } catch {
    // readBody throws PermanentError past the size cap and stream errors
    // (e.g. an abort mid-body) can surface as raw failures — every one of
    // them is "this image is unusable", which the contract says is null.
    return null;
  } finally {
    await response.body?.cancel().catch(() => {});
  }
}
