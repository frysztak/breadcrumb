import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { CaptureScreen } from "./capture-screen";

/**
 * Regression tests for the photo lane (2dn.9 follow-up): the "too many
 * photos" cap error must survive a partially accepted selection — the
 * previous code wiped the error whenever at least one file was accepted,
 * silently dropping the rejected page.
 *
 * Since the redesign (variant 1b) the four lanes share one card behind a tab
 * switcher, so each test opens the lane it exercises via `lane`.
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

function renderScreen({
  lane = "url",
  onQueueUrl = async () => {},
  onTranslateChange = () => {},
  onOpenEditor = vi.fn(),
}: {
  lane?: "url" | "text" | "photo" | "blank";
  onQueueUrl?: () => Promise<void>;
  onTranslateChange?: (value: boolean) => void;
  onOpenEditor?: (title: string) => void;
} = {}) {
  const onQueuePhotos = vi.fn();
  const onQueueText = vi.fn();
  const utils = render(
    <CaptureScreen
      capabilities={{
        hasVision: true,
        hasEmbeddings: false,
        primaryLanguage: "en",
      }}
      translate={false}
      initialLane={lane}
      onTranslateChange={onTranslateChange}
      onQueueUrl={onQueueUrl}
      onQueuePhotos={onQueuePhotos}
      onQueueText={onQueueText}
      onOpenEditor={onOpenEditor}
    />,
  );
  const fileInput = () => utils.container.querySelector('input[type="file"]')!;
  const select = (files: File[]) =>
    fireEvent.change(fileInput(), { target: { files } });
  return {
    ...utils,
    fileInput,
    select,
    onQueuePhotos,
    onQueueText,
    onQueueUrl,
    onOpenEditor,
  };
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  // jsdom does not implement createObjectURL; the screen calls it for
  // previews.
  let seq = 0;
  URL.createObjectURL = vi.fn(() => `blob:test-${seq++}`);
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => vi.unstubAllGlobals());

describe("CaptureScreen photo lane — cap errors", () => {
  it("keeps the 'too many photos' error visible when a 5-photo selection is partially accepted", async () => {
    const { select } = renderScreen({ lane: "photo" });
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
    const { fileInput, select } = renderScreen({ lane: "photo" });
    expect(fileInput()).toHaveAttribute(
      "accept",
      "image/jpeg,image/png,image/webp",
    );

    select([photo("iphone.heic", "image/heic")]);

    expect(
      screen.getByText(
        "iphone.heic is HEIC. Convert it to JPEG or PNG before uploading.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryAllByAltText("")).toHaveLength(0);
  });

  it("clears a previous error when a later selection is fully accepted", async () => {
    const { select } = renderScreen({ lane: "photo" });
    select([oversizedPhoto("big.jpg")]);
    expect(screen.getByText(/over 25 MB/)).toBeInTheDocument();

    select([photo("good.jpg")]);
    expect(await screen.findAllByAltText("")).toHaveLength(1);
    expect(screen.queryByText(/over 25 MB/)).not.toBeInTheDocument();
  });

  it("submits the photo lane through its form action", async () => {
    const { select, onQueuePhotos } = renderScreen({ lane: "photo" });
    const file = photo("page.jpg");
    select([file]);
    fireEvent.submit(
      screen.getByRole("button", { name: "Queue 1 photo" }).closest("form")!,
    );

    await waitFor(() => expect(onQueuePhotos).toHaveBeenCalledWith([file]));
    await waitFor(() => expect(screen.queryAllByAltText("")).toHaveLength(0));
  });
});

describe("CaptureScreen lanes", () => {
  it("shows one lane at a time and switches on the tab strip", async () => {
    renderScreen();
    expect(
      screen.getByRole("textbox", { name: "Paste a URL" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Paste text" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Paste text" }));

    expect(
      await screen.findByRole("textbox", { name: "Paste text" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Paste a URL" }),
    ).not.toBeInTheDocument();
  });

  it("submits the URL action with a named uncontrolled input and resets on success", async () => {
    const onQueueUrl = vi.fn().mockResolvedValue(undefined);
    renderScreen({ onQueueUrl });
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
    renderScreen({ onQueueUrl });
    const input = screen.getByRole("textbox", { name: "Paste a URL" });
    fireEvent.change(input, { target: { value: "not-a-url" } });
    fireEvent.submit(input.closest("form")!);

    expect(
      await screen.findByText("That doesn't look like a valid URL."),
    ).toBeInTheDocument();
    expect(onQueueUrl).not.toHaveBeenCalled();
  });

  it("queues pasted text and resets the textarea on success", async () => {
    const { onQueueText } = renderScreen({ lane: "text" });
    const textarea = screen.getByRole("textbox", { name: "Paste text" });
    fireEvent.change(textarea, {
      target: { value: "  Soup from a chat message\n1 onion  Fry it.  " },
    });
    fireEvent.submit(textarea.closest("form")!);

    await waitFor(() =>
      expect(onQueueText).toHaveBeenCalledWith(
        "Soup from a chat message\n1 onion  Fry it.",
      ),
    );
    expect(textarea).toHaveValue("");
  });

  it("queues pasted text with Ctrl+Enter", async () => {
    const { onQueueText } = renderScreen({ lane: "text" });
    const textarea = screen.getByRole("textbox", { name: "Paste text" });
    fireEvent.change(textarea, { target: { value: "Soup\n1 onion\nFry." } });
    fireEvent.keyDown(textarea, { key: "Enter", ctrlKey: true });

    await waitFor(() =>
      expect(onQueueText).toHaveBeenCalledWith("Soup\n1 onion\nFry."),
    );
  });

  it("guards pasted text at the server's 200,000-character limit", async () => {
    const { onQueueText } = renderScreen({ lane: "text" });
    const textarea = screen.getByRole("textbox", { name: "Paste text" });
    fireEvent.change(textarea, { target: { value: "x".repeat(200_001) } });
    fireEvent.submit(textarea.closest("form")!);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Text is too long",
    );
    expect(onQueueText).not.toHaveBeenCalled();
  });

  it("passes the translate toggle changes to the page", () => {
    const onTranslateChange = vi.fn();
    renderScreen({ onTranslateChange });
    fireEvent.click(
      screen.getByRole("checkbox", { name: /Translate to English/ }),
    );
    expect(onTranslateChange).toHaveBeenCalledWith(true);
  });

  it("carries the optional name from the blank lane into the editor", async () => {
    const { onOpenEditor } = renderScreen({ lane: "blank" });
    const input = screen.getByRole("textbox", {
      name: "Recipe name (optional)",
    });
    fireEvent.change(input, { target: { value: "  Sunday stew  " } });
    fireEvent.submit(input.closest("form")!);

    await waitFor(() =>
      expect(onOpenEditor).toHaveBeenCalledWith("Sunday stew"),
    );
  });

  it("keeps the blank lane out of the translate toggle", () => {
    renderScreen({ lane: "blank" });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(
      screen.getByText("You'll save it whenever you're ready"),
    ).toBeInTheDocument();
  });
});
