import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LoginRateLimiter,
  loginRateLimiter,
} from "../../../src/domain/auth/rate-limit.js";

const EMAIL = "alice@example.com";
const IP = "1.1.1.1";

describe("LoginRateLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-06T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("blocks the email budget, expires it, and clears it after success", () => {
    const limiter = new LoginRateLimiter();
    for (let failure = 0; failure < 10; failure += 1) {
      expect(limiter.isBlocked(EMAIL, IP)).toBe(false);
      limiter.recordFailure(EMAIL, IP);
    }
    expect(limiter.isBlocked(EMAIL, IP)).toBe(true);
    vi.advanceTimersByTime(15 * 60_000 + 1);
    expect(limiter.isBlocked(EMAIL, IP)).toBe(false);
    for (let failure = 0; failure < 10; failure += 1) {
      limiter.recordFailure(EMAIL, IP);
    }
    limiter.clear(EMAIL);
    expect(limiter.isBlocked(EMAIL, IP)).toBe(false);
  });

  it("keeps a sliding window blocked only while attacks continue", () => {
    const limiter = new LoginRateLimiter();
    for (let failure = 0; failure < 10; failure += 1) {
      limiter.recordFailure(EMAIL, IP);
    }
    for (let minute = 0; minute < 20; minute += 1) {
      vi.advanceTimersByTime(60_000);
      expect(limiter.isBlocked(EMAIL, IP)).toBe(true);
      limiter.recordFailure(EMAIL, IP);
    }
    vi.advanceTimersByTime(16 * 60_000);
    expect(limiter.isBlocked(EMAIL, IP)).toBe(false);
  });

  it("applies cross-email IP limits while bounding retained keys", () => {
    const ipLimited = new LoginRateLimiter({ ipMax: 3 });
    for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
      ipLimited.recordFailure(email, "9.9.9.9");
    }
    expect(ipLimited.isBlocked("d@example.com", "9.9.9.9")).toBe(true);
    expect(ipLimited.isBlocked("d@example.com", "8.8.8.8")).toBe(false);

    const bounded = new LoginRateLimiter({
      maxEntries: 2,
      emailMax: 1,
      ipMax: 1,
    });
    bounded.recordFailure("a@example.com", "1.1.1.1");
    bounded.recordFailure("b@example.com", "2.2.2.2");
    bounded.recordFailure("c@example.com", "3.3.3.3");
    expect(bounded.isBlocked("a@example.com", "1.1.1.1")).toBe(false);
    expect(bounded.isBlocked("b@example.com", "2.2.2.2")).toBe(true);
    expect(bounded.isBlocked("c@example.com", "3.3.3.3")).toBe(true);
  });

  it("exports the router's shared limiter", () => {
    expect(loginRateLimiter).toBeInstanceOf(LoginRateLimiter);
  });
});
