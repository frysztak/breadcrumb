import { hash, verify } from "@node-rs/argon2";

// OWASP baseline Argon2id parameters (T10 / raz.9): memory 19 MiB, 2
// iterations, 1 lane. The @node-rs/argon2 default algorithm is Argon2id.
export const PASSWORD_HASH_OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Argon2id-hashes a password. Length policy lives in the Zod input schemas,
 * not here (raz.9). */
export function hashPassword(password: string): Promise<string> {
  return hash(password, PASSWORD_HASH_OPTIONS);
}

export function verifyPassword(
  encoded: string,
  password: string,
): Promise<boolean> {
  return verify(encoded, password);
}

/**
 * Fixed Argon2id hash of a throwaway value, verified against when the login
 * email does not exist. Running a real verify (rather than skipping it) keeps
 * the unknown-email path's wall time comparable to the wrong-password path, so
 * response timing does not reveal whether an account exists (raz.9 acceptance).
 */
export const DUMMY_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$kNolvtVizMi0YYMcD0PSFA$kg9XBUv8RAA58Aa2RXFF7AsUElFsRU76pkaDF5EyIrs";

/** Burn the same argon2 work as one verify, discarding the result. */
export function runDummyVerify(password: string): Promise<boolean> {
  return verifyPassword(DUMMY_PASSWORD_HASH, password);
}
