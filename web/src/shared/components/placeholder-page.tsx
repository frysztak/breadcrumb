import type { ReactNode } from "react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";

/** Placeholder body for feature screens that land with their Phase 1 issues.
 * Styled to the DS empty state (feedback.css .bc-empty): centered, 52px
 * circular amber glyph, Newsreader title, muted body — not the default
 * dashed-box Empty. Each feature passes its own empty-state message, per the
 * mockups (e.g. "Nothing in flight"). */
export function PlaceholderPage({
  title,
  emptyTitle,
  glyph,
  children,
}: {
  title: string;
  emptyTitle: string;
  glyph: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto max-w-(--content-max) px-6 pt-8">
      <title>{title}</title>
      <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
        {title}
      </h1>
      <Empty className="mt-6 gap-3 rounded-none border-0 p-12">
        <EmptyMedia
          variant="default"
          className="mb-1 size-13 rounded-full border border-border bg-muted text-primary"
        >
          {glyph}
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="font-display text-xl font-medium">
            {emptyTitle}
          </EmptyTitle>
          <EmptyDescription className="max-w-[42ch]">
            {children}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}
