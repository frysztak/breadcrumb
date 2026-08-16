import type { SVGProps } from "react";

/** The ribbon path: a cookbook ribbon, notched at the foot. Shared by the
 * React mark and public/favicon.svg — keep the two in sync. */
const RIBBON =
  "M14.6 10.4c-.2-2.2 1.2-3.7 3.4-3.9 8.2-.7 16.6-.6 24.6.2 2.2.2 3.4 1.6 3.4 3.8.2 13.6-.1 27.2-.9 40.6-.1 2.3-2 3.3-3.9 2L31 44.6c-1-.7-2.2-.7-3.2 0L17.6 52c-1.9 1.4-3.8.4-3.9-1.9-.6-13.2-.7-26.4.9-39.7Z";

/**
 * App mark: the ribbon with two crumbs caught behind it, drawn in
 * currentColor. The crumbs disappear below ~20px (they turn to mush), so
 * pass `crumbs={false}` at favicon sizes — the ribbon alone carries it.
 */
export function LogoMark({
  crumbs = true,
  ...props
}: SVGProps<SVGSVGElement> & { crumbs?: boolean }) {
  return (
    <svg viewBox="0 0 64 64" fill="currentColor" aria-hidden {...props}>
      <path d={RIBBON} />
      {crumbs ? (
        <>
          <ellipse
            cx="54.4"
            cy="38.6"
            rx="2.8"
            ry="2.3"
            transform="rotate(20 54.4 38.6)"
          />
          <ellipse cx="59.4" cy="46.6" rx="1.8" ry="1.5" />
        </>
      ) : null}
    </svg>
  );
}

/**
 * Mark plus wordmark, as it appears in the sidebar header and on the login
 * card: an amber tile carrying the ribbon, then "Breadcrumb" with the
 * period in primary.
 */
export function Wordmark({ className }: { className?: string }) {
  return (
    <div className={className}>
      <div className="flex size-[26px] flex-none items-center justify-center rounded-md bg-primary text-primary-foreground">
        <LogoMark className="size-[19px]" />
      </div>
      <span className="font-display text-[17px] font-medium tracking-[-0.01em]">
        Breadcrumb<span className="text-primary">.</span>
      </span>
    </div>
  );
}
