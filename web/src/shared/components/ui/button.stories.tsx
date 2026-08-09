import type { Meta, StoryObj } from "@storybook/react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";

import { Button } from "./button";

// Example story (raz.24 #7). Storybook consumes the same shadcn theme as the
// app (preview.ts imports styles/app.css).
const meta = {
  title: "ui/Button",
  component: Button,
  parameters: {
    layout: "centered",
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => <Button>Add recipe</Button>,
};

export const PrimaryWithIcon: Story = {
  render: () => (
    <Button>
      <Plus data-icon="inline-start" />
      Add recipe
    </Button>
  ),
};

export const Outline: Story = {
  render: () => (
    <Button variant="outline">
      <RefreshCw data-icon="inline-start" />
      Retry
    </Button>
  ),
};

export const Ghost: Story = {
  render: () => <Button variant="ghost">Discard</Button>,
};

export const Destructive: Story = {
  render: () => (
    <Button variant="destructive">
      <Trash2 data-icon="inline-start" />
      Discard import
    </Button>
  ),
};

export const Small: Story = {
  render: () => (
    <Button size="sm">
      <Plus data-icon="inline-start" />
      Add recipe
    </Button>
  ),
};

export const Disabled: Story = {
  render: () => <Button disabled>Importing…</Button>,
};
