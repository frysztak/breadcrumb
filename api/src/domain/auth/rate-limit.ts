// Login brute-force guard (raz.9 #5).
//
// Two sliding windows, both in-memory:
//   - per email: at most EMAIL_MAX failed attempts per WINDOW
//   - per source IP: a coarser IP_MAX ceiling, so an attacker rotating random
//     emails is still throttled from one source and cannot burn unbounded
//     argon2 work (each failed login runs a 19 MiB / t=2 verify).
//
// Blocked attempts are ALSO recorded: isBlocked() must be paired with
// recordFailure(), which keeps the window sliding — a sustained attack stays
// blocked instead of re-arming after a fixed 15-minute reset.
//
// LIMITATIONS (documented, deliberate): state is per-process memory — correct
// for a single-instance self-hosted install, and it resets on restart. A
// NAT-shared household shares the per-IP budget, and a multi-instance
// deployment needs a shared store (Redis or a DB table); the class is that
// seam. A successful login clears the email's budget only; the IP budget
// expires naturally.

const EMAIL_MAX = 10;
const IP_MAX = 30;
const WINDOW_MS = 15 * 60_000;
// Hard cap on distinct keys (emails + IPs) so the maps cannot grow
// unbounded; the oldest-inserted entry is evicted beyond this.
const MAX_ENTRIES = 20_000;

export interface LoginRateLimiterOptions {
  emailMax?: number;
  ipMax?: number;
  windowMs?: number;
  maxEntries?: number;
}

export class LoginRateLimiter {
  private readonly byEmail = new Map<string, number[]>();
  private readonly byIp = new Map<string, number[]>();
  private readonly emailMax: number;
  private readonly ipMax: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;

  constructor(options: LoginRateLimiterOptions = {}) {
    this.emailMax = options.emailMax ?? EMAIL_MAX;
    this.ipMax = options.ipMax ?? IP_MAX;
    this.windowMs = options.windowMs ?? WINDOW_MS;
    this.maxEntries = options.maxEntries ?? MAX_ENTRIES;
  }

  /** True when this email or its source IP has exhausted its failure budget
   * within the window. Call before doing the credential work. */
  isBlocked(email: string, ip: string): boolean {
    this.prune();
    return (
      (this.byEmail.get(email)?.length ?? 0) >= this.emailMax ||
      (this.byIp.get(ip)?.length ?? 0) >= this.ipMax
    );
  }

  /** Records one rejected attempt (wrong credentials or a blocked one). */
  recordFailure(email: string, ip: string): void {
    this.prune();
    this.push(this.byEmail, email);
    this.push(this.byIp, ip);
  }

  /** Called on successful login so a valid user is never throttled. */
  clear(email: string): void {
    this.byEmail.delete(email);
  }

  private push(map: Map<string, number[]>, key: string): void {
    const list = map.get(key) ?? [];
    list.push(Date.now());
    map.set(key, list);
    while (map.size > this.maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  /** Drops failures outside the window; empty keys are removed. */
  private prune(): void {
    const now = Date.now();
    this.pruneMap(this.byEmail, now);
    this.pruneMap(this.byIp, now);
  }

  private pruneMap(map: Map<string, number[]>, now: number): void {
    for (const [key, list] of map) {
      const alive = list.filter((t) => now - t < this.windowMs);
      if (alive.length === 0) map.delete(key);
      else if (alive.length !== list.length) map.set(key, alive);
    }
  }
}

export const loginRateLimiter = new LoginRateLimiter();
