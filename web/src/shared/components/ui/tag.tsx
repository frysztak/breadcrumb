import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";

import { cn } from "@/shared/lib/utils";

/** The six taxonomy chip colours (tokens/colors.css --tag-*). The document
 * stores tag names only, so the dot colour is derived from the name: a
 * stable hash keeps one tag the same colour everywhere it appears without
 * needing a colour column. */
const TAG_COLORS = [
  "var(--tag-mains)",
  "var(--tag-veg)",
  "var(--tag-sweet)",
  "var(--tag-spice)",
  "var(--tag-breakfast)",
  "var(--tag-drinks)",
] as const;

export function tagColor(name: string): string {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) | 0;
  }
  return TAG_COLORS[Math.abs(hash) % TAG_COLORS.length]!;
}

/** DS `.bc-tag` (components/core/core.css): a 24px chip on --surface-raised
 * with a 6px taxonomy dot. Deliberately not Badge — Badge is the 20px status
 * pill (Draft/Archived); this is the recipe-taxonomy chip and the two are
 * different shapes on purpose. */
function Tag({
  className,
  color,
  children,
  render,
  ...props
}: useRender.ComponentProps<"span"> & { color?: string }) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(
          "inline-flex h-6 items-center gap-1.5 rounded-sm border border-border bg-(--surface-raised) px-[9px] text-xs leading-4 text-(--text-muted) whitespace-nowrap transition-[background-color,border-color,color]",
          className,
        ),
        children: (
          <>
            <span
              aria-hidden="true"
              className="size-1.5 flex-none rounded-full"
              style={{ background: color ?? "var(--crust-400)" }}
            />
            {children}
          </>
        ),
      },
      props,
    ),
    render,
    state: { slot: "tag" },
  });
}

export { Tag };
