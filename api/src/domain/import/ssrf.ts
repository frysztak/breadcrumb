/**
 * SSRF guards for the fetch step (breadcrumb-2dn.2, TECH_DESIGN T6).
 *
 * The fetch task makes outbound requests from URL captured by users, so the
 * URL is attacker-adjacent input twice over: the capture route validates
 * http(s) only (capture.ts), but the fetch step must NOT trust that — the
 * job row could have been written by an older deploy, and the DNS record
 * behind a user-chosen hostname can change between validation and connect.
 *
 * Three layers, all enforced HERE:
 *
 *  1. protocol re-check — http(s) only (file:, ftp:, data: are refused);
 *  2. a PRE-CONNECT lookup of the hostname — any resolved address in a
 *     private/reserved range refuses the URL before a socket is opened
 *     (also the ONLY layer that catches literal private IPs: undici skips
 *     its lookup for IP-literal hosts);
 *  3. a CONNECT-TIME lookup injected into the undici Agent — the same
 *     check re-runs at the moment the TCP connection is made, closing the
 *     DNS-rebinding gap (attacker flips the record between 2 and 3).
 *
 * Failure is a PermanentError — an address that is private today will be
 * private on every retry, and the message is user-readable.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import { PermanentError, IMPORT_ERROR_KEYS } from "../../jobs/retry.js";

// ---------------------------------------------------------------------------
// Address classification
// ---------------------------------------------------------------------------

const V4_BYTE = (a: string) => Number(a);

/** IPv4 private/reserved ranges (RFC 1918, 5737, 6598, 6890, 3927, …). */
export function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map(V4_BYTE);
  if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b, c] = octets;
  if (a === undefined || b === undefined || c === undefined) return false;

  if (a === 0) return true; // "this network" (0.0.0.0/8)
  if (a === 10) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (100.64.0.0/10)
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF assignments (192.0.0.0/24)
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1 (192.0.2.0/24)
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking (198.18/15)
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast (224/4) + reserved (240/4)
  return false;
}

/** IPv6 private/reserved ranges (RFC 4291, 4193, 3849, 6052/6146 mapped). */
export function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::") return true; // unspecified
  if (lower === "::1") return true; // loopback
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA (fc00::/7)
  if (
    lower.startsWith("fe8") ||
    lower.startsWith("fe9") ||
    lower.startsWith("fea") ||
    lower.startsWith("feb")
  ) {
    return true; // link-local (fe80::/10)
  }
  if (lower.startsWith("ff")) return true; // multicast
  if (lower.startsWith("2001:db8")) return true; // documentation (RFC 3849)
  if (lower.startsWith("64:ff9b")) return true; // NAT64 well-known prefix
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): classify
  // the embedded IPv4. Also catches 4-in-6 forms of every private v4 range.
  const v4tail = /^::(?:ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (v4tail !== null) return isPrivateIpv4(v4tail[1]!);
  return false;
}

/** True for any private/reserved address in either family. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true; // not a valid IP at all — refuse rather than guess
}

// ---------------------------------------------------------------------------
// Host lookups
// ---------------------------------------------------------------------------

export interface PublicHostResult {
  /** Resolved addresses (all families). */
  addresses: { address: string; family: number }[];
}

/**
 * Resolves a hostname and refuses the URL when ANY resolved address is
 * private (a public host with one internal A record is refused — a
 * rebinding attacker needs only one). IP-literal hostnames are checked
 * directly. Throws PermanentError with the user-facing key on a private
 * address; DNS failures propagate to the caller (the fetch layer maps them
 * to TransientError — retryable).
 */
export async function assertPublicHost(
  hostname: string,
): Promise<PublicHostResult> {
  const literal = isIP(hostname);
  if (literal !== 0) {
    if (isPrivateAddress(hostname)) {
      throw new PermanentError(`refused to fetch private address ${hostname}`, {
        key: IMPORT_ERROR_KEYS.addressNotAllowed,
      });
    }
    return { addresses: [{ address: hostname, family: literal }] };
  }

  const addresses = await lookup(hostname, { all: true, verbatim: true });
  const privateHit = addresses.find((a) => isPrivateAddress(a.address));
  if (privateHit !== undefined) {
    throw new PermanentError(
      `refused to fetch ${hostname}: resolves to private address ${privateHit.address}`,
      { key: IMPORT_ERROR_KEYS.addressNotAllowed },
    );
  }
  return { addresses };
}

/**
 * The connect-time re-check for the undici Agent (layer 3). Mirrors node's
 * dns.lookup callback contract (undici passes its connect options through
 * to net.connect): cb(err) or, with all:true, cb(null, [{address, family}]),
 * else cb(null, address, family).
 */
export type ConnectLookup = import("node:net").LookupFunction;

/** The lookup function undici's Agent calls at TCP connect time. */
export function makeConnectLookup(): ConnectLookup {
  return (hostname, options, callback) => {
    // node's LookupFunction callback type demands an address argument even
    // for error calls — narrow the signature for the error-only path.
    const fail = (err: Error) => (callback as (err: Error | null) => void)(err);
    lookup(hostname, { all: true, verbatim: true })
      .then((addresses) => {
        const privateHit = addresses.find((a) => isPrivateAddress(a.address));
        if (privateHit !== undefined) {
          fail(
            new Error(
              `refused to connect to ${hostname}: private address ${privateHit.address}`,
            ),
          );
          return;
        }
        if (options.all) {
          callback(
            null,
            addresses.map((a) => ({ address: a.address, family: a.family })),
          );
        } else {
          const first = addresses[0];
          if (first === undefined) {
            fail(new Error(`no addresses for ${hostname}`));
            return;
          }
          callback(null, first.address, first.family);
        }
      })
      .catch((err: Error) => fail(err));
  };
}
