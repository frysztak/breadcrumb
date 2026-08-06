import { describe, expect, it } from "vitest";

import type { ApiRouter } from "./api-types.js";

// breadcrumb-raz.27 #3: the web workspace vitest pipeline is wired and
// `just test` covers it. The type import above is the compile-time proof
// that api-types.ts resolves (itself a type-only import from @breadcrumb/api
// — TECH_DESIGN T5: type imports erase at compile time, no server code in
// the bundle). Real feature tests (Testing Library, tRPC mock link) land
// with the web shell — see breadcrumb-raz.24 / the raz.27 follow-up bead.
describe("web vitest pipeline", () => {
  it("resolves the workspace API router types", () => {
    const proof: ApiRouter | undefined = undefined;
    expect(proof).toBeUndefined();
  });
});
