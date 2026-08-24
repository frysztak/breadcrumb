import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";

const mocks = vi.hoisted(() => {
  const tokens = [
    {
      id: "token-1",
      name: "Browser extension",
      scope: "capture" as const,
      createdAt: new Date("2026-01-01T00:00:00Z"),
      lastUsedAt: null,
    },
  ];
  let created = 0;
  const list = vi.fn(async () => ({ items: [...tokens] }));
  const create = vi.fn(async ({ name }: { name: string }) => {
    created += 1;
    const token = {
      id: `token-${created + 1}`,
      name,
      scope: "capture" as const,
      createdAt: new Date("2026-02-01T00:00:00Z"),
      lastUsedAt: null,
    };
    tokens.unshift(token);
    return { ...token, token: `secret-${created}` };
  });
  const revoke = vi.fn(async ({ id }: { id: string }) => {
    const index = tokens.findIndex((token) => token.id === id);
    if (index >= 0) tokens.splice(index, 1);
    return { ok: true };
  });
  const toast = vi.fn();
  return { tokens, list, create, revoke, toast, reset: () => (created = 0) };
});

vi.mock("@/trpc/client", () => ({
  api: {
    tokens: {
      pathFilter: () => ({ queryKey: ["tokens"] }),
      list: {
        queryOptions: () => ({
          queryKey: ["tokens", "list"],
          queryFn: mocks.list,
        }),
      },
      revoke: {
        mutationOptions: () => ({ mutationFn: mocks.revoke }),
      },
    },
  },
  trpcClient: {
    tokens: {
      create: { mutate: mocks.create },
    },
  },
}));

vi.mock("@/shared/components/ui/toast", () => ({
  toast: { add: mocks.toast },
}));

import { ApiTokenSettings } from "./api-token-settings";

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <ApiTokenSettings />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  mocks.list.mockClear();
  mocks.create.mockClear();
  mocks.revoke.mockClear();
  mocks.toast.mockClear();
  mocks.tokens.splice(0, mocks.tokens.length, {
    id: "token-1",
    name: "Browser extension",
    scope: "capture",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    lastUsedAt: null,
  });
  mocks.reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Object.defineProperty(window.navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
});

describe("ApiTokenSettings", () => {
  it("lists token metadata without rendering a token secret", async () => {
    renderPage();

    expect(await screen.findAllByText("Browser extension")).not.toHaveLength(0);
    expect(screen.getAllByText("Capture")).not.toHaveLength(0);
    expect(screen.getAllByText("Never used")).not.toHaveLength(0);
    expect(screen.queryByText(/secret-/)).not.toBeInTheDocument();
  });

  it("shows the created plaintext once, supports copying, and clears it on close", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    renderPage();

    await user.type(
      await screen.findByRole("textbox", { name: "Token name" }),
      "Phone capture",
    );
    await user.click(screen.getByRole("button", { name: "Create token" }));

    expect(await screen.findByText("secret-1")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Copy token" }));
    expect(writeText).toHaveBeenCalledWith("secret-1");
    expect(screen.getByText("Token copied")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "I've saved it" }));
    await waitFor(() =>
      expect(screen.queryByText("secret-1")).not.toBeInTheDocument(),
    );
  });

  it("confirms a revoke and refreshes the token list", async () => {
    const user = userEvent.setup();
    renderPage();

    await screen.findAllByText("Browser extension");
    await user.click(
      screen.getAllByRole("button", { name: "Revoke: Browser extension" })[0]!,
    );
    expect(await screen.findByText("Revoke token?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Revoke token" }));

    await waitFor(() =>
      expect(mocks.revoke.mock.calls[0]?.[0]).toEqual({ id: "token-1" }),
    );
    expect(
      await screen.findByText("No capture tokens yet"),
    ).toBeInTheDocument();
    expect(mocks.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Token revoked",
    });
  });
});
