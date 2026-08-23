import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { CaptureScreen } from "./capture-screen";

/**
 * Regression tests for the photo lane (2dn.9 follow-up): the "too many
 * photos" cap error must survive a partially accepted selection — the
 * previous code wiped the error whenever at least one file was accepted,
 * silently dropping the rejected page.
 */

function photo(name: string, type = "image/jpeg"): File {
  return new File(["x"], name, { type });
}

function oversizedPhoto(name: string): File {
  const file = photo(name);
  // File.size is a prototype getter; override on the instance (the check
  // under test is file.size > MAX_PHOTO_BYTES).
  Object.defineProperty(file, "size", { value: 25 * 1024 * 1024 + 1 });
  return file;
}

function renderScreen(onQueueUrl: () => Promise<void> = async () => {}) {
  const onQueuePhotos = vi.fn();
  const utils = render(
    <CaptureScreen
      capabilities={{
        hasVision: true,
        hasEmbeddings: false,
        primaryLanguage: "en",
      }}
      translate={false}
      onTranslateChange={() => {}}
      onQueueUrl={onQueueUrl}
      onQueuePhotos={onQueuePhotos}
      onOpenEditor={() => {}}
    />,
  );
  const input = utils.container.querySelector('input[type="file"]')!;
  const select = (files: File[]) =>
    fireEvent.change(input, { target: { files } });
  return { ...utils, input, select, onQueuePhotos, onQueueUrl };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  // jsdom does not implement createObjectURL; the screen calls it for
  // previews. Also stub matchMedia for useIsMobile (desktop layout).
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  let seq = 0;
  URL.createObjectURL = vi.fn(() => `blob:test-${seq++}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => vi.unstubAllGlobals());

describe("CaptureScreen photo lane — cap errors", () => {
  it("keeps the 'too many photos' error visible when a 5-photo selection is partially accepted", async () => {
    const { select } = renderScreen();
    select([
      photo("1.jpg"),
      photo("2.jpg"),
      photo("3.jpg"),
      photo("4.jpg"),
      photo("5.jpg"),
    ]);

    // 4 previews accepted — and the rejected 5th is announced, not dropped
    // silently.
    expect(await screen.findAllByAltText("")).toHaveLength(4);
    expect(screen.getByText("Up to 4 photos per recipe.")).toBeInTheDocument();
  });

  it("rejects HEIC locally and does not offer it in the file picker", () => {
    const { input, select } = renderScreen();
    expect(input).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");

    select([photo("iphone.heic", "image/heic")]);

    expect(
      screen.getByText(
        "iphone.heic is HEIC. Convert it to JPEG or PNG before uploading.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryAllByAltText("")).toHaveLength(0);
  });

  it("clears a previous error when a later selection is fully accepted", async () => {
    const { select } = renderScreen();
    select([oversizedPhoto("big.jpg")]);
    expect(screen.getByText(/over 25 MB/)).toBeInTheDocument();

    select([photo("good.jpg")]);
    expect(await screen.findAllByAltText("")).toHaveLength(1);
    expect(screen.queryByText(/over 25 MB/)).not.toBeInTheDocument();
  });

  it("submits the URL action with a named uncontrolled input and resets on success", async () => {
    const onQueueUrl = vi.fn().mockResolvedValue(undefined);
    renderScreen(onQueueUrl);
    const input = screen.getByRole("textbox", { name: "Paste a URL" });
    fireEvent.change(input, {
      target: { value: " https://example.com/recipe " },
    });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() =>
      expect(onQueueUrl).toHaveBeenCalledWith("https://example.com/recipe"),
    );
    expect(input).toHaveValue("");
  });

  it("renders URL validation errors from the form action", async () => {
    const onQueueUrl = vi.fn().mockResolvedValue(undefined);
    renderScreen(onQueueUrl);
    const input = screen.getByRole("textbox", { name: "Paste a URL" });
    fireEvent.change(input, { target: { value: "not-a-url" } });
    fireEvent.submit(input.closest("form")!);

    expect(
      await screen.findByText("That doesn't look like a valid URL."),
    ).toBeInTheDocument();
    expect(onQueueUrl).not.toHaveBeenCalled();
  });

  it("submits the photo lane through its form action", async () => {
    const { select, onQueuePhotos } = renderScreen();
    const file = photo("page.jpg");
    select([file]);
    fireEvent.submit(
      screen.getByRole("button", { name: "Queue 1 photo" }).closest("form")!,
    );

    await waitFor(() => expect(onQueuePhotos).toHaveBeenCalledWith([file]));
    await waitFor(() => expect(screen.queryAllByAltText("")).toHaveLength(0));
  });
});
