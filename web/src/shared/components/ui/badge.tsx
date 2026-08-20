import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/shared/lib/utils";

const badgeVariants = cva(
  // DS .bc-badge (components/core/core.css): 20px tall, 8px side padding,
  // fully round, semibold 12px/1 with the DS wide tracking, 4px icon gap.
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 text-xs leading-none font-semibold tracking-wide whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        /* DS status tones (.bc-badge--neutral/primary/info/success/warning/
           danger). Each is a tinted surface + a LIGHTER text step (crust-300,
           sage-300, herb-300, honey-300, paprika-300) + a matching hairline —
           not shadcn's solid fill, and not an opacity trick on the flat
           --primary/--info/... colours. `default` above stays the solid amber
           chip; `primary` is the soft one the mockups actually use for
           status. */
        neutral: "border-(--border-subtle) bg-muted text-(--text-muted)",
        primary:
          "border-(--primary-soft-border) bg-(--primary-soft) text-(--crust-300)",
        info: "border-(--info-soft-border) bg-(--info-soft) text-(--sage-300)",
        success:
          "border-(--success-soft-border) bg-(--success-soft) text-(--herb-300)",
        warning:
          "border-(--warning-soft-border) bg-(--warning-soft) text-(--honey-300)",
        danger:
          "border-(--destructive-soft-border) bg-(--destructive-soft) text-(--paprika-300)",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ variant }), className),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
