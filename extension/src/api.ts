import {
  createTRPCClient,
  httpBatchLink,
  isTRPCClientError,
} from "@trpc/client";
import type { AppRouter } from "@breadcrumb/api";

import { instancePath } from "./url.js";

export interface ApiSettings {
  baseUrl: string;
  token: string;
}

export type BreadcrumbClient = ReturnType<typeof createApiClient>;

export function createApiClient(settings: ApiSettings) {
  return createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: instancePath(settings.baseUrl, "trpc"),
        headers: () => ({
          Authorization: `Bearer ${settings.token}`,
        }),
        fetch: (url, init) =>
          fetch(url, {
            ...init,
            // The extension authenticates explicitly. Do not send ambient
            // cookies from a browser profile to an arbitrary instance.
            credentials: "omit",
            cache: "no-store",
          }),
      }),
    ],
  });
}

export type ConnectionResult =
  | {
      ok: true;
      displayName: string;
      email: string;
    }
  | {
      ok: false;
      kind: "url" | "token" | "disabled" | "server";
      message: string;
    };

function trpcCode(error: unknown): string | undefined {
  if (!isTRPCClientError<AppRouter>(error)) return undefined;
  return error.data?.appCode ?? error.data?.code;
}

/**
 * Runs the cheap public health probe before the authenticated identity probe.
 * The diagnostic input is deliberately opt-in: normal auth.me keeps its
 * existing null-for-unauthenticated contract, while setup can distinguish a
 * bad token from a token whose owner has been disabled.
 */
export async function testConnection(
  client: BreadcrumbClient,
): Promise<ConnectionResult> {
  try {
    await client.health.ping.query();
  } catch {
    return {
      ok: false,
      kind: "url",
      message: "Could not reach a Breadcrumb API at this URL.",
    };
  }

  try {
    const user = await client.auth.me.query({ diagnostic: true });
    if (user === null) {
      return {
        ok: false,
        kind: "token",
        message: "The API token was not accepted.",
      };
    }
    return {
      ok: true,
      displayName: user.displayName,
      email: user.email,
    };
  } catch (error) {
    const code = trpcCode(error);
    if (code === "FORBIDDEN") {
      return {
        ok: false,
        kind: "disabled",
        message: "This Breadcrumb account is disabled.",
      };
    }
    if (code === "UNAUTHORIZED") {
      return {
        ok: false,
        kind: "token",
        message: "The API token was not accepted.",
      };
    }
    return {
      ok: false,
      kind: "server",
      message: "Breadcrumb rejected the connection check.",
    };
  }
}

export function captureErrorMessage(error: unknown): string {
  const code = trpcCode(error);
  if (code === "UNAUTHORIZED") {
    return "This API token is no longer valid. Test the connection in Settings.";
  }
  if (code === "FORBIDDEN") {
    return "This Breadcrumb account is disabled.";
  }
  if (code === "BAD_REQUEST") {
    return "Breadcrumb rejected this page URL.";
  }
  return "Could not save this page. Test the connection in Settings.";
}
