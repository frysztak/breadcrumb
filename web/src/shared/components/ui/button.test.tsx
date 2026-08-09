import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { Button } from "@/shared/components/ui/button";

// Example component test (raz.24 #7): Testing Library against the base-UI
// Button. Behaviour is what's exercised (classes are inert in jsdom).
describe("Button", () => {
  it("renders its label and fires onClick", async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Sign in</Button>);
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("disables while pending and keeps the label", () => {
    render(<Button disabled>Importing</Button>);
    const button = screen.getByRole("button", {
      name: "Importing",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });
});
