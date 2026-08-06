import { describe, expect, it } from "vitest";

import {
  DUMMY_PASSWORD_HASH,
  hashPassword,
  PASSWORD_HASH_OPTIONS,
  runDummyVerify,
  verifyPassword,
} from "../../../src/domain/auth/passwords.js";

// raz.9 #1: Argon2id with the OWASP baseline params; verify roundtrip;
// the dummy-verify timing equalizer must actually burn argon2 work.
describe("passwords (raz.9)", () => {
  it("hashes and verifies a password roundtrip", async () => {
    const password = "correct horse battery staple";
    const encoded = await hashPassword(password);
    expect(encoded.startsWith("$argon2id$")).toBe(true);
    await expect(verifyPassword(encoded, password)).resolves.toBe(true);
    await expect(verifyPassword(encoded, "wrong password")).resolves.toBe(
      false,
    );
  });

  it("uses the OWASP baseline Argon2id parameters", async () => {
    expect(PASSWORD_HASH_OPTIONS).toEqual({
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
    const encoded = await hashPassword("parameter-probe-123456");
    expect(encoded).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  });

  it("runDummyVerify burns a real argon2 verify against a fixed hash", async () => {
    // The fixed hash is a valid Argon2id hash of a known value.
    expect(DUMMY_PASSWORD_HASH.startsWith("$argon2id$v=19$m=19456")).toBe(true);
    const started = performance.now();
    await runDummyVerify("anything");
    const elapsed = performance.now() - started;
    // A real argon2 verify at these params takes ~10s of ms; a no-op or
    // early-return would be sub-ms. Loose floor proves work actually ran.
    expect(elapsed).toBeGreaterThan(5);
  });
});
