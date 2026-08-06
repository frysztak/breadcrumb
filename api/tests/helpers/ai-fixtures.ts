import { mkdir, writeFile } from "node:fs/promises";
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
    await writeFile(fixturePath, `${JSON.stringify(this.entries, null, 2)}\n`);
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
