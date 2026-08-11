/**
 * Client-side URL validation for the capture screen (breadcrumb-2dn.10).
 *
 * Mirrors the server's zod perimeter (http(s) only — capture.ts) and the
 * literal-address half of the SSRF guard (domain/import/ssrf.ts): obvious
 * private/loopback/link-local targets are refused INLINE on the form so the
 * user sees a translated message instead of a failed job later. DNS-based
 * checks (hostname resolves to a private range) cannot run in the browser —
 * those stay the fetch step's job (ssrf.ts), which re-checks everything at
 * connect time anyway.
 *
 * Returns a translation key (capture:lanes.url.errors.*) or null when the
 * URL is capturable.
 */

const V4 = (s: string) => Number(s);

/** RFC 1918/5737/6890/3927 literal ranges — same classification as ssrf.ts. */
export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const [a = NaN, b = NaN, c = NaN] = parts.map(V4);
  if ([a, b, c].some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF + TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA
  if (/^fe[89ab]/.test(lower)) return true; // link-local
  if (lower.startsWith("ff")) return true; // multicast
  if (lower.startsWith("2001:db8")) return true; // documentation
  // IPv4-mapped/compatible (::ffff:a.b.c.d and the canonical hex form
  // ::ffff:7f00:1 the WHATWG parser produces): classify the embedded IPv4.
  const v4Mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (v4Mapped !== null) {
    const hi = parseInt(v4Mapped[1]!, 16);
    const lo = parseInt(v4Mapped[2]!, 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  return false;
}

/** Hostnames that can never be a public capture target. */
const PRIVATE_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "broadcasthost",
]);

export type UrlCheckError = "invalid" | "protocol" | "private";

/** null when capturable, else the error key. */
export function checkCaptureUrl(raw: string): UrlCheckError | null {
  const trimmed = raw.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "invalid";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return "protocol";
  }

  const host = url.hostname.toLowerCase();
  if (PRIVATE_HOSTNAMES.has(host) || host.endsWith(".local")) return "private";
  if (host === "") return "invalid";
  // The WHATWG hostname getter keeps the brackets on IPv6 literals.
  const bareHost = host.startsWith("[") ? host.slice(1, -1) : host;
  if (isPrivateIpv4(bareHost) || isPrivateIpv6(bareHost)) return "private";
  return null;
}
