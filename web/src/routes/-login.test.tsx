import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: "error" as "error" | undefined,
  navigate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({
    useSearch: () => (mocks.search === undefined ? {} : { oidc: mocks.search }),
  }),
  redirect: vi.fn(),
  useRouter: () => ({ navigate: mocks.navigate }),
}));

vi.mock("@/features/auth/login", () => ({
  LoginPage: ({ oidcFailed }: { oidcFailed?: boolean }) => (
    <div>{oidcFailed ? "OIDC failure" : "No failure"}</div>
  ),
}));

vi.mock("@/trpc/client", () => ({ api: { auth: { me: {} } } }));
vi.mock("@/shared/lib/query-client", () => ({ queryClient: {} }));

import { LoginRoute } from "./login";

afterEach(() => {
  mocks.search = "error";
  mocks.navigate.mockClear();
});

describe("LoginRoute", () => {
  it("shows an OIDC failure once and replaces its query parameter", async () => {
    render(<LoginRoute />);

    expect(screen.getByText("OIDC failure")).toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/login",
        search: {},
        replace: true,
      }),
    );
  });

  it("does not change a normal login URL", () => {
    mocks.search = undefined;
    render(<LoginRoute />);

    expect(screen.getByText("No failure")).toBeInTheDocument();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
