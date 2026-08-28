import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";

const mocks = vi.hoisted(() => ({
  loginError: {
    message: "invalid email or password",
    data: { appCode: "UNAUTHORIZED" },
  },
  navigate: vi.fn(),
  setQueryData: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({
    error: mocks.loginError,
    mutateAsync: vi.fn(),
  }),
  useQuery: () => ({ data: { enabled: false, providerName: null } }),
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
});
