import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Config parsing regression tests (breadcrumb-2dn.2 review): the SSRF
 * escape hatch must parse booleans EXPLICITLY. z.coerce.boolean() coerces
 * via JS truthiness — "false" and "0" would become true and silently
 * disable the SSRF guard in a deployment the operator believes is
 * protected. Anything unrecognized must fail config validation loudly.
 *
 * config.ts snapshots process.env at module load, so each case re-imports
 * it fresh with vi.resetModules() (vitest isolates module registries per
 * test file, so this never leaks into other files).
 */

const BASE_ENV: Record<string, string> = {
  DATABASE_URL: "postgres://test:test@localhost:5432/test",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function loadConfig() {
  const mod = await import("../../src/config.js");
  return mod.config as { FETCH_ALLOW_PRIVATE_NETWORK: boolean };
}

describe("transcription configuration", () => {
  it("defaults the transcription endpoint to the main LLM endpoint", async () => {
    vi.stubEnv("BREADCRUMB_LLM_BASE_URL", "https://llm.example/v1");
    vi.stubEnv("MODEL_TRANSCRIPTION", "whisper-fixture");
    const mod = await import("../../src/config.js");
    expect(mod.config.TRANSCRIPTION_BASE_URL).toBe("https://llm.example/v1");
    expect(mod.hasTranscription).toBe(true);
  });

  it("keeps a dedicated transcription endpoint independent", async () => {
    vi.stubEnv("BREADCRUMB_LLM_BASE_URL", "https://llm.example/v1");
    vi.stubEnv("TRANSCRIPTION_BASE_URL", "https://speech.example/v1");
    const mod = await import("../../src/config.js");
    expect(mod.config.TRANSCRIPTION_BASE_URL).toBe("https://speech.example/v1");
    expect(mod.hasTranscription).toBe(false);
  });
});

describe("OIDC configuration", () => {
  it("enables only a complete Pennywise-compatible OIDC setup", async () => {
    vi.stubEnv("OIDC_ISSUER", "https://auth.example.test");
    vi.stubEnv("OIDC_CLIENT_ID", "breadcrumb");
    vi.stubEnv("OIDC_CLIENT_SECRET", "client-secret");
    vi.stubEnv(
      "OIDC_REDIRECT_URL",
      "https://breadcrumb.example.test/auth/oidc/callback",
    );
    vi.stubEnv("OIDC_PROVIDER_NAME", "authelia");

    const mod = await import("../../src/config.js");
    expect(mod.hasOidc).toBe(true);
    expect(mod.config.OIDC_PROVIDER_NAME).toBe("authelia");
    expect(mod.configForLog.OIDC_CLIENT_SECRET).toBe("[redacted]");
  });

  it("rejects a partial OIDC setup", async () => {
    vi.stubEnv("OIDC_ISSUER", "https://auth.example.test");
    vi.stubEnv("OIDC_CLIENT_ID", undefined);
    vi.stubEnv("OIDC_CLIENT_SECRET", undefined);
    vi.stubEnv("OIDC_REDIRECT_URL", undefined);

    await expect(import("../../src/config.js")).rejects.toThrow(
      /required when any OIDC_\* connection value is set/,
    );
  });
});

describe("FETCH_ALLOW_PRIVATE_NETWORK parsing", () => {
  it("accepts the complete explicit true/false vocabulary", async () => {
    const cases = [
      ["true", true],
      ["1", true],
      ["yes", true],
      ["on", true],
      ["TRUE", true],
      ["false", false],
      ["0", false],
      ["no", false],
      ["off", false],
      ["FALSE", false],
      ["", false],
    ] as const;

    for (const [value, expected] of cases) {
      vi.stubEnv("FETCH_ALLOW_PRIVATE_NETWORK", value);
      vi.resetModules();
      expect(
        (await loadConfig()).FETCH_ALLOW_PRIVATE_NETWORK,
        `FETCH_ALLOW_PRIVATE_NETWORK=${JSON.stringify(value)}`,
      ).toBe(expected);
      vi.unstubAllEnvs();
    }
  });

  it("defaults to false when the variable is absent (guard stays ON)", async () => {
    for (const [key, value] of Object.entries(BASE_ENV)) {
      vi.stubEnv(key, value);
    }
    const config = await loadConfig();
    expect(config.FETCH_ALLOW_PRIVATE_NETWORK).toBe(false);
  });

  it("rejects an unrecognized value instead of guessing (fail loud)", async () => {
    vi.stubEnv("FETCH_ALLOW_PRIVATE_NETWORK", "maybe");
    await expect(loadConfig()).rejects.toThrow();
  });

  it("never treats a whitespace-padded value as truthy", async () => {
    vi.stubEnv("FETCH_ALLOW_PRIVATE_NETWORK", "  false  ");
    const config = await loadConfig();
    expect(config.FETCH_ALLOW_PRIVATE_NETWORK).toBe(false);
  });
});
