import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";

interface OidcConfig {
  enabled: boolean;
  providerName: string | null;
  passwordLoginEnabled: boolean;
}

const mocks = vi.hoisted(() => ({
  loginError: {
    message: "invalid email or password",
    data: { appCode: "UNAUTHORIZED" },
  } as { message: string; data: { appCode: string } } | null,
  oidcConfig: {
    enabled: false,
    providerName: null,
    passwordLoginEnabled: true,
  } as OidcConfig,
  navigate: vi.fn(),
  setQueryData: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({
    error: mocks.loginError,
    mutateAsync: vi.fn(),
  }),
  useQuery: () => ({ data: mocks.oidcConfig }),
  useQueryClient: () => ({ setQueryData: mocks.setQueryData }),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: mocks.navigate }),
}));

vi.mock("@/trpc/client", () => ({
  api: {
    auth: {
      login: { mutationOptions: () => ({}) },
      me: { queryKey: () => ["auth", "me"] },
      oidcConfig: { queryOptions: () => ({}) },
    },
  },
}));

import { LoginPage } from "./login";

beforeEach(async () => {
  await i18n.changeLanguage("en");
  mocks.loginError = {
    message: "invalid email or password",
    data: { appCode: "UNAUTHORIZED" },
  };
  mocks.oidcConfig = {
    enabled: false,
    providerName: null,
    passwordLoginEnabled: true,
  };
});

describe("LoginPage", () => {
  it.each([
    ["en", "Invalid email or password."],
    ["pl", "Nieprawidłowy e-mail lub hasło."],
  ])("translates invalid credentials in %s", async (language, expected) => {
    await i18n.changeLanguage(language);
    render(<LoginPage />);

    expect(screen.getByText(expected)).toBeInTheDocument();
    expect(
      screen.queryByText("invalid email or password"),
    ).not.toBeInTheDocument();
  });

  it("offers the provider alongside the credential form", () => {
    mocks.loginError = null;
    mocks.oidcConfig = {
      enabled: true,
      providerName: "authelia",
      passwordLoginEnabled: true,
    };
    render(<LoginPage />);

    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Continue with Authelia" }),
    ).toHaveAttribute("href", "/auth/oidc/login");
  });

  it("drops the credential form on an OIDC-only instance", () => {
    mocks.loginError = null;
    mocks.oidcConfig = {
      enabled: true,
      providerName: "authelia",
      passwordLoginEnabled: false,
    };
    render(<LoginPage />);

    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Continue with Authelia" }),
    ).toHaveAttribute("href", "/auth/oidc/login");
    expect(screen.getByText("Password login is disabled")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your administrator has set Authelia as the only sign-in method.",
      ),
    ).toBeInTheDocument();
  });

  it("names an unrecognised provider from its configured name", () => {
    mocks.loginError = null;
    mocks.oidcConfig = {
      enabled: true,
      providerName: "Pocket ID",
      passwordLoginEnabled: false,
    };
    render(<LoginPage />);

    expect(
      screen.getByRole("link", { name: "Continue with Pocket ID" }),
    ).toBeInTheDocument();
  });

  it("still reports a failed provider hand-off when OIDC-only", () => {
    mocks.loginError = null;
    mocks.oidcConfig = {
      enabled: true,
      providerName: "authelia",
      passwordLoginEnabled: false,
    };
    render(<LoginPage oidcFailed />);

    expect(
      screen.getByText(
        "Your identity provider could not sign you in. Try again.",
      ),
    ).toBeInTheDocument();
  });
});
