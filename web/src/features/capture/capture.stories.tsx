import type { Meta, StoryObj } from "@storybook/react";

import { TooltipProvider } from "@/shared/components/ui/tooltip";
import { CaptureScreen, type CaptureCapabilities } from "./capture-screen";

// Add recipe screen states (breadcrumb-2dn.10): empty form, with-preview,
// vision-disabled, submitting. The screen is presentational — stories feed
// capabilities and callbacks directly, no tRPC/query providers needed.
const CAPS: CaptureCapabilities = {
  hasVision: true,
  hasEmbeddings: true,
  primaryLanguage: "pl",
};

// A real File so the preview path runs end-to-end (object URLs + img).
function photoFile(name: string, type: string): File {
  return new File([new Uint8Array([0xff, 0xd8, 0xff])], name, { type });
}

const meta = {
  title: "features/CaptureScreen",
  component: CaptureScreen,
  parameters: {
    layout: "fullscreen",
  },
  render: (args) => (
    <TooltipProvider>
      <CaptureScreen {...args} />
    </TooltipProvider>
  ),
} satisfies Meta<typeof CaptureScreen>;

export default meta;
type Story = StoryObj<typeof meta>;

export const EmptyForm: Story = {
  args: {
    capabilities: CAPS,
    translate: true,
    onTranslateChange: () => {},
    onQueueUrl: async () => {},
    onQueuePhotos: async () => {},
    onQueueText: async () => {},
    onOpenEditor: () => {},
  },
};

export const VisionDisabled: Story = {
  args: {
    ...EmptyForm.args,
    capabilities: { ...CAPS, hasVision: false },
  },
};

export const WithPreview: Story = {
  args: {
    ...EmptyForm.args,
    initialPhotos: [
      photoFile("page-1.jpg", "image/jpeg"),
      photoFile("page-2.jpg", "image/jpeg"),
      photoFile("page-3.jpg", "image/jpeg"),
    ],
  },
};

export const Submitting: Story = {
  args: {
    ...EmptyForm.args,
    onQueueUrl: () => new Promise<void>(() => {}),
    onQueuePhotos: () => new Promise<void>(() => {}),
  },
};
