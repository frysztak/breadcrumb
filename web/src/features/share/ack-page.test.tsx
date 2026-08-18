import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import i18n from "@/i18n";
import { ShareAckPage } from "./ack-page";

/**
 * Share acknowledgement screen (2dn.15): the jobId variant says "saving
 * your recipe" and links to the inbox; each ack error code renders its own
 * message (a closed set shared with api/src/http/share.ts — an unknown code
 * falls back to the server message, never raw text).
 */
beforeEach(async () => {
  await i18n.changeLanguage("en");
});

describe("ShareAckPage", () => {
  it("shows the saving state and inbox link for a jobId", () => {
    render(<ShareAckPage error={undefined} />);
    expect(screen.getByText("Saving your recipe")).toBeInTheDocument();
    const inbox = screen.getByRole("button", { name: /Open inbox/ });
    expect(inbox).toHaveAttribute("href", "/inbox");
  });

  it("renders the no-input error copy", () => {
    render(<ShareAckPage error="no-input" />);
    expect(
      screen.getByText("This share couldn't be saved"),
    ).toBeInTheDocument();
    expect(screen.getByText(/nothing to import/i)).toBeInTheDocument();
  });

  it("renders HEIC conversion guidance", () => {
    render(<ShareAckPage error="heic" />);
    expect(
      screen.getByText(/Convert the photo to JPEG or PNG/i),
    ).toBeInTheDocument();
  });

  it("renders the network (service-worker) error copy", () => {
    render(<ShareAckPage error="network" />);
    expect(screen.getByText(/No connection/i)).toBeInTheDocument();
  });

  it("falls back to the server message for unknown codes", () => {
    render(<ShareAckPage error="not-a-real-code" />);
    expect(
      screen.getByText("This share couldn't be saved"),
    ).toBeInTheDocument();
    expect(screen.getByText(/server couldn't save/i)).toBeInTheDocument();
  });
});
