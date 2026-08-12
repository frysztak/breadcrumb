import * as React from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";

import { ImportInboxContent, type InboxJob } from "./index";

const now = new Date();

function job(overrides: Partial<InboxJob>): InboxJob {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    inputKind: "url",
    inputRef: "https://example.com/recipe",
    blobId: null,
    status: "queued",
    step: "fetch",
    lastError: null,
    recipeId: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

const meta = {
  title: "Features/Import inbox",
  component: ImportInboxContent,
  args: {
    onCapture: () => {},
    onReview: () => {},
    onRetry: async () => {},
    onDismiss: async () => {},
    onOpenRecipe: () => {},
    onOpenLibraryCopy: () => {},
  },
} satisfies Meta<typeof ImportInboxContent>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Queued: Story = {
  args: {
    jobs: [job({ status: "queued", inputKind: "text", inputRef: null })],
  },
};

export const Running: Story = {
  args: { jobs: [job({ status: "running", step: "match_foods" })] },
};

export const NeedsReview: Story = {
  args: {
    jobs: [
      job({
        status: "needs_review",
        recipeId: "00000000-0000-0000-0000-000000000002",
      }),
    ],
  },
};

export const Failed: Story = {
  args: {
    jobs: [
      job({
        status: "failed",
        lastError: JSON.stringify({ key: "inbox:error.pageNoRecipe" }),
      }),
    ],
  },
};

export const Done: Story = {
  args: {
    jobs: [
      job({
        status: "done",
        recipeId: "00000000-0000-0000-0000-000000000002",
      }),
    ],
  },
};

export const Duplicate: Story = {
  args: {
    jobs: [
      job({
        status: "duplicate",
        recipeId: "00000000-0000-0000-0000-000000000002",
      }),
    ],
  },
};

export const Empty: Story = {
  args: { jobs: [] },
};

export const FailedWithLongError: Story = {
  args: {
    jobs: [
      job({
        status: "failed",
        lastError:
          "The source page could not be read because its recipe content is no longer available.",
      }),
    ],
  },
};

export const LiveTransition: Story = {
  args: { jobs: [] },
  render: () => <TransitionDemo />,
};

function TransitionDemo() {
  const [status, setStatus] = React.useState<InboxJob["status"]>("queued");
  const [step, setStep] = React.useState("fetch");

  React.useEffect(() => {
    const running = window.setTimeout(() => setStatus("running"), 1_000);
    const matching = window.setTimeout(() => setStep("match_foods"), 2_000);
    const review = window.setTimeout(() => setStatus("needs_review"), 3_000);
    return () => {
      window.clearTimeout(running);
      window.clearTimeout(matching);
      window.clearTimeout(review);
    };
  }, []);

  return (
    <ImportInboxContent
      jobs={[
        job({
          status,
          step,
          recipeId:
            status === "needs_review"
              ? "00000000-0000-0000-0000-000000000002"
              : null,
        }),
      ]}
      onReview={() => {}}
    />
  );
}
