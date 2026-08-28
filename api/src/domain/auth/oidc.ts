import { and, count, eq, sql } from "drizzle-orm";
import * as oidc from "openid-client";
import { z } from "zod";

import { config, hasOidc } from "../../config.js";
import { db } from "../../db/client.js";
import { users, type User } from "../../db/schema/index.js";
import { AppError } from "../../errors.js";

/** Values generated for one Authorization Code + PKCE redirect. */
export interface OidcAuthorizationRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** OIDC identity claims used to find or provision a local user. */
export interface OidcIdentity {
  issuer: string;
  subject: string;
  email: string;
  /** Only an explicitly true provider claim may link a local account by email. */
  emailVerified: boolean;
  displayName: string;
}

/** Small boundary around openid-client, so HTTP-route tests need no IdP. */
export interface OidcClient {
  authorizationUrl(request: OidcAuthorizationRequest): Promise<string>;
  exchange(
    callbackUrl: URL,
    request: OidcAuthorizationRequest,
  ): Promise<OidcIdentity>;
}

const oidcClaimsSchema = z.object({
  sub: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email(),
  // Self-hosted providers sometimes omit this claim or serialize it as a
  // string. Missing/false values can create a new OIDC account but cannot
  // attach the identity to an existing local password account.
  email_verified: z
    .union([z.boolean(), z.literal("true"), z.literal("false")])
    .optional(),
  name: z.string().trim().min(1).max(100).optional(),
});

export class OidcIdentityClaimsError extends Error {
  readonly reason = "invalid_identity_claims";

  constructor() {
    super("OIDC identity must include a subject and email address");
    this.name = "OidcIdentityClaimsError";
  }
}

let clientPromise: Promise<OidcClient> | undefined;

/** Returns the configured OIDC client, discovering provider metadata once. */
export function getOidcClient(): Promise<OidcClient> {
  if (!hasOidc) throw new Error("OIDC is not configured");

  if (clientPromise === undefined) {
    clientPromise = createOidcClient();
    // A transient discovery failure must not poison every later login attempt.
    void clientPromise.catch(() => {
      clientPromise = undefined;
    });
  }
  return clientPromise;
}

async function createOidcClient(): Promise<OidcClient> {
  const { issuer, clientId, clientSecret, redirectUrl } = oidcConfig();
  const configuration = await oidc.discovery(
    new URL(issuer),
    clientId,
    clientSecret,
    // Pennywise's documented Authelia setup specifies client_secret_post.
    oidc.ClientSecretPost(clientSecret),
  );
  const discoveredIssuer = configuration.serverMetadata().issuer;
  if (typeof discoveredIssuer !== "string" || discoveredIssuer === "") {
    throw new Error("OIDC discovery response did not include an issuer");
  }

  return {
    async authorizationUrl(request) {
      const codeChallenge = await oidc.calculatePKCECodeChallenge(
        request.codeVerifier,
      );
      return oidc.buildAuthorizationUrl(configuration, {
        redirect_uri: redirectUrl,
        response_type: "code",
        scope: "openid profile email",
        state: request.state,
        nonce: request.nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).href;
    },

    async exchange(callbackUrl, request) {
      const tokens = await oidc.authorizationCodeGrant(
        configuration,
        callbackUrl,
        {
          pkceCodeVerifier: request.codeVerifier,
          expectedState: request.state,
          expectedNonce: request.nonce,
          idTokenExpected: true,
        },
      );
      const idTokenClaims = tokens.claims();
      if (idTokenClaims === undefined) {
        throw new Error("OIDC token response did not include ID token claims");
      }

      // Some providers put email/profile claims only on UserInfo. Its subject
      // is checked against the already validated ID token subject by
      // openid-client before the response reaches us.
      let claims: unknown = idTokenClaims;
      if (typeof idTokenClaims.email !== "string") {
        if (typeof tokens.access_token !== "string") {
          throw new Error(
            "OIDC token response did not include an access token",
          );
        }
        const userInfo = await oidc.fetchUserInfo(
          configuration,
          tokens.access_token,
          idTokenClaims.sub,
        );
        claims = { ...idTokenClaims, ...userInfo };
      }

      return identityFromClaims(discoveredIssuer, claims);
    },
  };
}

function oidcConfig(): {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUrl: string;
} {
  const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, OIDC_REDIRECT_URL } =
    config;
  if (
    OIDC_ISSUER === undefined ||
    OIDC_CLIENT_ID === undefined ||
    OIDC_CLIENT_SECRET === undefined ||
    OIDC_REDIRECT_URL === undefined
  ) {
    throw new Error("OIDC is not configured");
  }
  return {
    issuer: OIDC_ISSUER,
    clientId: OIDC_CLIENT_ID,
    clientSecret: OIDC_CLIENT_SECRET,
    redirectUrl: OIDC_REDIRECT_URL,
  };
}

function identityFromClaims(issuer: string, claims: unknown): OidcIdentity {
  const parsed = oidcClaimsSchema.safeParse(claims);
  if (!parsed.success) throw new OidcIdentityClaimsError();
  return {
    issuer,
    subject: parsed.data.sub,
    email: parsed.data.email,
    emailVerified:
      parsed.data.email_verified === true ||
      parsed.data.email_verified === "true",
    displayName: parsed.data.name ?? parsed.data.email,
  };
}

/**
 * Finds the stable issuer+subject mapping or creates it. The transaction-wide
 * advisory lock makes two first OIDC callbacks serialize, so exactly one user
 * observes an empty instance and receives the initial admin role.
 */
export async function provisionOidcUser(identity: OidcIdentity): Promise<User> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(728345622)`);

    const [mappedUser] = await tx
      .select()
      .from(users)
      .where(
        and(
          eq(users.oidcIssuer, identity.issuer),
          eq(users.oidcSubject, identity.subject),
        ),
      )
      .limit(1);
    if (mappedUser !== undefined) return mappedUser;

    // A verified email can link a pre-existing password account once. Never
    // replace a mapping already assigned to a different OIDC subject.
    const [emailUser] = await tx
      .select()
      .from(users)
      .where(eq(users.email, identity.email))
      .limit(1);
    if (emailUser !== undefined) {
      // Do not let a callback claim an identity slot on a disabled account.
      // Otherwise a later re-enable would hand the account to that subject.
      if (emailUser.disabledAt !== null) {
        throw new AppError(
          "FORBIDDEN",
          "OIDC identity cannot be linked to a disabled account",
        );
      }
      if (!identity.emailVerified) {
        throw new AppError(
          "FORBIDDEN",
          "OIDC email must be verified before linking a local account",
        );
      }
      if (emailUser.oidcIssuer !== null || emailUser.oidcSubject !== null) {
        throw new AppError(
          "FORBIDDEN",
          "OIDC identity is linked to another account",
        );
      }
      const [linkedUser] = await tx
        .update(users)
        .set({
          oidcIssuer: identity.issuer,
          oidcSubject: identity.subject,
        })
        .where(eq(users.id, emailUser.id))
        .returning();
      if (linkedUser === undefined) {
        throw new Error("OIDC user link update returned no row");
      }
      return linkedUser;
    }

    const [userCount] = await tx.select({ n: count() }).from(users);
    const [createdUser] = await tx
      .insert(users)
      .values({
        email: identity.email,
        passwordHash: null,
        displayName: identity.displayName,
        oidcIssuer: identity.issuer,
        oidcSubject: identity.subject,
        role: Number(userCount?.n ?? 0) === 0 ? "admin" : "user",
      })
      .returning();
    if (createdUser === undefined) {
      throw new Error("OIDC user insert returned no row");
    }
    return createdUser;
  });
}
