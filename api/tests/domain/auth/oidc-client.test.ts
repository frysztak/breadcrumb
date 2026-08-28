import { createSign, generateKeyPairSync } from "node:crypto";

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type {
  OidcAuthorizationRequest,
  OidcClient,
} from "../../../src/domain/auth/oidc.js";

const ISSUER = "https://auth.example.test";
const CLIENT_ID = "breadcrumb";
const CLIENT_SECRET = "test-client-secret";
const REDIRECT_URL = "https://breadcrumb.example.test/auth/oidc/callback";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2_048,
});
const jwk = {
  ...(publicKey.export({ format: "jwk" }) as JsonWebKey),
  alg: "RS256",
  kid: "test-key",
  use: "sig",
};

let client: OidcClient;
let tokenRequest: URLSearchParams | undefined;

beforeAll(async () => {
  process.env.OIDC_ISSUER = ISSUER;
  process.env.OIDC_CLIENT_ID = CLIENT_ID;
  process.env.OIDC_CLIENT_SECRET = CLIENT_SECRET;
  process.env.OIDC_REDIRECT_URL = REDIRECT_URL;

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : input.toString(),
      );
      if (url.href === `${ISSUER}/.well-known/openid-configuration`) {
        return json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          jwks_uri: `${ISSUER}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
        });
      }
      if (url.href === `${ISSUER}/token`) {
        const requestBody = new URLSearchParams(String(init?.body ?? ""));
        tokenRequest = requestBody;
        return json({
          access_token: "test-access-token",
          id_token: signedIdToken(
            requestBody.get("code") === "no-email-verified" ? null : "true",
          ),
          token_type: "Bearer",
        });
      }
      if (url.href === `${ISSUER}/jwks`) return json({ keys: [jwk] });
      throw new Error(`unexpected OIDC request: ${url.href}`);
    },
  );

  const oidc = await import("../../../src/domain/auth/oidc.js");
  client = await oidc.getOidcClient();
}, 30_000);

afterEach(() => {
  tokenRequest = undefined;
});

afterAll(() => vi.unstubAllGlobals());

describe("OIDC client", () => {
  it("uses discovery, PKCE, client_secret_post, and normalized ID-token claims", async () => {
    const request: OidcAuthorizationRequest = {
      state: "state-value",
      nonce: "nonce-value",
      codeVerifier: "verifier-value-that-is-long-enough-for-the-test",
    };
    const authorizationUrl = new URL(await client.authorizationUrl(request));
    expect(authorizationUrl.origin).toBe(ISSUER);
    expect(authorizationUrl.pathname).toBe("/authorize");
    expect(authorizationUrl.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authorizationUrl.searchParams.get("redirect_uri")).toBe(
      REDIRECT_URL,
    );
    expect(authorizationUrl.searchParams.get("response_type")).toBe("code");
    expect(authorizationUrl.searchParams.get("scope")).toBe(
      "openid profile email",
    );
    expect(authorizationUrl.searchParams.get("state")).toBe(request.state);
    expect(authorizationUrl.searchParams.get("nonce")).toBe(request.nonce);
    expect(authorizationUrl.searchParams.get("code_challenge_method")).toBe(
      "S256",
    );

    const callback = new URL(REDIRECT_URL);
    callback.searchParams.set("code", "test-code");
    callback.searchParams.set("state", request.state);
    await expect(client.exchange(callback, request)).resolves.toEqual({
      issuer: ISSUER,
      subject: "oidc-subject",
      email: "ada@example.com",
      emailVerified: true,
      displayName: "Ada Lovelace",
    });
    expect(tokenRequest).toBeDefined();
    expect(tokenRequest!.get("client_id")).toBe(CLIENT_ID);
    expect(tokenRequest!.get("client_secret")).toBe(CLIENT_SECRET);
    expect(tokenRequest!.get("code")).toBe("test-code");
    expect(tokenRequest!.get("code_verifier")).toBe(request.codeVerifier);
    expect(tokenRequest!.get("grant_type")).toBe("authorization_code");
    expect(tokenRequest!.get("redirect_uri")).toBe(REDIRECT_URL);
  });

  it("accepts a missing email_verified claim without treating it as verified", async () => {
    const request: OidcAuthorizationRequest = {
      state: "state-value",
      nonce: "nonce-value",
      codeVerifier: "verifier-value-that-is-long-enough-for-the-test",
    };
    const callback = new URL(REDIRECT_URL);
    callback.searchParams.set("code", "no-email-verified");
    callback.searchParams.set("state", request.state);

    await expect(client.exchange(callback, request)).resolves.toMatchObject({
      email: "ada@example.com",
      emailVerified: false,
    });
  });
});

function signedIdToken(emailVerified: true | "true" | null = "true"): string {
  const now = Math.floor(Date.now() / 1_000);
  const header = base64url({ alg: "RS256", kid: "test-key", typ: "JWT" });
  const payload = base64url({
    aud: CLIENT_ID,
    email: "Ada@example.com",
    ...(emailVerified === null ? {} : { email_verified: emailVerified }),
    exp: now + 300,
    iat: now,
    iss: ISSUER,
    name: "Ada Lovelace",
    nonce: "nonce-value",
    sub: "oidc-subject",
  });
  const signingInput = `${header}.${payload}`;
  const signature = createSign("RSA-SHA256")
    .update(signingInput)
    .end()
    .sign(privateKey)
    .toString("base64url");
  return `${signingInput}.${signature}`;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });
}
