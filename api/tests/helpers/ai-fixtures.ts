import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  AiProvider,
  ChatRequest,
  ChatResponse,
  EmbedRequest,
  EmbedResponse,
} from "../../src/ai/provider.js";

// T13: LLM calls sit behind AiProvider; unit tests replay recorded fixtures
// offline. RecordingClient captures calls for writing fixtures; ReplayClient
// plays them back by index (calls are sequential in every scenario we test).

export type FixtureEntry =
  | { kind: "chat"; request: ChatRequest; response: ChatResponse }
  | { kind: "embed"; request: EmbedRequest; response: EmbedResponse };

export class RecordingClient implements AiProvider {
  readonly entries: FixtureEntry[] = [];

  constructor(private readonly inner: AiProvider) {}

  async chat(req: ChatRequest): Promise<ChatResponse> {
    const response = await this.inner.chat(req);
    this.entries.push({ kind: "chat", request: req, response });
    return response;
  }

  async embed(req: EmbedRequest): Promise<EmbedResponse> {
    const response = await this.inner.embed(req);
    this.entries.push({ kind: "embed", request: req, response });
    return response;
  }

  async save(fixturePath: string): Promise<void> {
    await mkdir(path.dirname(fixturePath), { recursive: true });
    await writeFile(
      fixturePath,
      `${JSON.stringify(redact(this.entries), null, 2)}\n`,
    );
  }
}

export class ReplayClient implements AiProvider {
  private idx = 0;

  constructor(private readonly entries: FixtureEntry[]) {}

  chat(_req: ChatRequest): Promise<ChatResponse> {
    const entry = this.entries[this.idx++];
    if (entry === undefined || entry.kind !== "chat") {
      throw new Error(
        `fixture exhausted at index ${this.idx - 1}: no chat entry (recording mismatch?)`,
      );
    }
    return Promise.resolve(entry.response);
  }

  embed(_req: EmbedRequest): Promise<EmbedResponse> {
    const entry = this.entries[this.idx++];
    if (entry === undefined || entry.kind !== "embed") {
      throw new Error(
        `fixture exhausted at index ${this.idx - 1}: no embed entry (recording mismatch?)`,
      );
    }
    return Promise.resolve(entry.response);
  }
}

/** Fails any call — used to prove the budget check happens before the wire. */
export class FailClosedProvider implements AiProvider {
  chat(): Promise<ChatResponse> {
    throw new Error("FailClosedProvider.chat must not be called");
  }
  embed(): Promise<EmbedResponse> {
    throw new Error("FailClosedProvider.embed must not be called");
  }
}

/**
 * Defensive secret redaction on fixture write (raz.27 #2): never persist API
 * keys/tokens in committed fixtures, even if a provider request shape grows
 * to carry them. ANCHORED to whole keys — an unanchored /token/i also hits
 * promptTokens/completionTokens/maxTokens and corrupts the fixture's number
 * columns with strings (review finding).
 */
const REDACT_KEYS =
  /^(api_?key|secret|authorization|access_?token|refresh_?token)$/i;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) =>
        REDACT_KEYS.test(k) ? [k, "[redacted]"] : [k, redact(v)],
      ),
    );
  }
  return value;
}

/**
 * RECORD=1 support (raz.27 #2): with RECORD=1, run `scenario` against the
 * REAL provider (needs BREADCRUMB_LLM_BASE_URL / API key) and write the
 * fixture; the default run replays the committed fixture offline with zero
 * network access. Failure-path fixtures (e.g. structured-double-fail.json)
 * cannot be recorded — a provider outage is not recordable — so those stay
 * hand-authored.
 */
export async function recordOrReplay<T>(
  fixturePath: string,
  scenario: (client: AiProvider) => Promise<T>,
): Promise<T> {
  if (process.env.RECORD === "1") {
    const { getProvider } = await import("../../src/ai/client.js");
    const recording = new RecordingClient(getProvider());
    const result = await scenario(recording);
    await recording.save(fixturePath);
    return result;
  }
  const entries = JSON.parse(
    await readFile(fixturePath, "utf8"),
  ) as FixtureEntry[];
  return scenario(new ReplayClient(entries));
}
