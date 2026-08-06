import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LoginRateLimiter,
  loginRateLimiter,
} from "../../../src/domain/auth/rate-limit.js";

// raz.9 #5 unit tests: sliding windows (email 10 / IP 30 per 15 min),
// blocked attempts keep the window extended, bounded memory, clear-on-success.
// Uses a fresh instance per test with fake timers; `loginRateLimiter` is the
// shared singleton used by the auth router (its state is integration-tested).

describe("LoginRateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-06T12:00:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("blocks an email at the 10-failure budget", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(false);
      limiter.recordFailure("alice@example.com", "1.1.1.1");
    }
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(true);
  });

  it("forgets failures outside the 15-minute window", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 10; i += 1) {
      limiter.recordFailure("alice@example.com", "1.1.1.1");
    }
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(true);

    vi.advanceTimersByTime(15 * 60_000 + 1);
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(false);
  });

  it("keeps the window extended while blocked attempts keep coming", () => {
    const limiter = new LoginRateLimiter();
    // Hammer from t=0: 10 failures, then a blocked attempt every minute.
    for (let i = 0; i < 10; i += 1) {
      limiter.recordFailure("alice@example.com", "1.1.1.1");
    }
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(true);

    // 20 more minutes of hammering: every attempt is blocked AND recorded, so
    // the sliding window never empties — no fixed 15-min re-arm.
    for (let minute = 1; minute <= 20; minute += 1) {
      vi.advanceTimersByTime(60_000);
      expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(true);
      limiter.recordFailure("alice@example.com", "1.1.1.1");
    }

    // Stop attacking; 16 minutes of silence slides everything out.
    vi.advanceTimersByTime(16 * 60_000);
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(false);
  });

  it("applies a per-IP ceiling across distinct emails", () => {
    const limiter = new LoginRateLimiter({ ipMax: 3 });
    // 3 failures from one IP across different emails -> IP blocked.
    limiter.recordFailure("a@example.com", "9.9.9.9");
    limiter.recordFailure("b@example.com", "9.9.9.9");
    expect(limiter.isBlocked("c@example.com", "9.9.9.9")).toBe(false);
    limiter.recordFailure("c@example.com", "9.9.9.9");
    expect(limiter.isBlocked("d@example.com", "9.9.9.9")).toBe(true);
    // A different source IP is unaffected.
    expect(limiter.isBlocked("d@example.com", "8.8.8.8")).toBe(false);
  });

  it("evicts the oldest key beyond maxEntries so memory stays bounded", () => {
    const limiter = new LoginRateLimiter({
      maxEntries: 2,
      emailMax: 1,
      ipMax: 1,
    });
    limiter.recordFailure("a@example.com", "1.1.1.1");
    limiter.recordFailure("b@example.com", "2.2.2.2");
    limiter.recordFailure("c@example.com", "3.3.3.3"); // evicts a@/1.1.1.1

    // Evicted oldest key: its failure is forgotten entirely.
    expect(limiter.isBlocked("a@example.com", "1.1.1.1")).toBe(false);
    // Retained keys still count toward their budgets.
    expect(limiter.isBlocked("b@example.com", "2.2.2.2")).toBe(true);
    expect(limiter.isBlocked("c@example.com", "3.3.3.3")).toBe(true);
  });

  it("clear() resets the email budget on successful login", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 10; i += 1) {
      limiter.recordFailure("alice@example.com", "1.1.1.1");
    }
    limiter.clear("alice@example.com");
    expect(limiter.isBlocked("alice@example.com", "1.1.1.1")).toBe(false);
  });

  it("exports the shared singleton used by the auth router", () => {
    expect(loginRateLimiter).toBeInstanceOf(LoginRateLimiter);
  });
});
