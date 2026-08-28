import { describe, expect, it } from "vitest";

import { navigationDenylist } from "./navigation-denylist";

const bypassesAppShell = (pathname: string) =>
  navigationDenylist.some((rule) => rule.test(pathname));

describe("service-worker navigation denylist", () => {
  it("sends OIDC login and callback navigations to Fastify", () => {
    expect(bypassesAppShell("/auth/oidc/login")).toBe(true);
    expect(bypassesAppShell("/auth/oidc/callback")).toBe(true);
  });

  it("retains the app-shell fallback for client routes", () => {
    expect(bypassesAppShell("/login")).toBe(false);
    expect(bypassesAppShell("/library")).toBe(false);
  });
});
