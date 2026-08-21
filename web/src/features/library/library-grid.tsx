import * as React from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { LoaderCircle, Plus, Search, Soup, Users } from "lucide-react";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import { PageActions } from "@/shared/components/page-actions";

import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { Input } from "@/shared/components/ui/input";
import { Skeleton } from "@/shared/components/ui/skeleton";

/** UI projection of recipes.list — the library card (breadcrumb-2dn.14).
 * Deliberately excludes tags (deferred, breadcrumb-wee) and the full image:
 * only the thumb derivative URL may ever reach an <img> here. */
export interface LibraryCard {
  id: string;
  title: string;
  servings: string | null;
  state: "draft" | "reviewed";
  mainImageThumbUrl: string | null;
}

export interface LibraryGridProps {
  /** Already client-side-filtered cards, in date-added order (newest first). */
  cards: LibraryCard[];
  /** Cards loaded from the server so far, BEFORE the title filter. The
   * filter scope copy is honest about this split (item 3). */
  loadedCount: number;
  isLoading: boolean;
  hasMore: boolean;
  isFetchingMore: boolean;
  filterQuery: string;
  onFilterChange: (query: string) => void;
  draftsOnly: boolean;
  onDraftsOnlyChange: (value: boolean) => void;
  onOpen: (id: string) => void;
  onCapture: () => void;
  onLoadMore: () => void;
}

/** Grid gap in px — keep in sync with gap-x-5 / pb-5 below. */
const GRID_GAP = 20;
/** Card height below the 4:3 thumbnail, at the DS's .bc-recipe__body
 * metrics: 12px top + 16px bottom padding, a two-line title at 17px/1.28,
 * an 8px gap and the 16px meta row. The title area reserves both lines so
 * the row height is deterministic (no jumps when data lands, mockup 4e) —
 * the mockup's own titles all fit on one line, but real ones do not. */
const CARD_BODY = 96;

/** `width` is the GRID's width, not the viewport's — the rail and the page
 * gutters are already subtracted. Screen 4a is 1280 wide, which leaves the
 * grid 984px and draws four columns; thresholds keyed to viewport-sized
 * numbers (1024) fell to three there and made every card ~80px too wide.
 * 960 is 4 × 231 + 3 × 20, i.e. the mockup's own card width. */
export function columnsForWidth(width: number): number {
  if (width >= 960) return 4;
  if (width >= 640) return 3;
  return 2;
}

/** Virtualisation unit is the ROW (T9), not the card: the virtualizer only
 * ever mounts the visible row band, and each row is a CSS grid of cards. */
export function chunkCards<T>(cards: readonly T[], columns: number): T[][] {
  const rows: T[][] = [];
  for (let i = 0; i < cards.length; i += columns) {
    rows.push(cards.slice(i, i + columns));
  }
  return rows;
}

/** Column count from the grid wrapper's measured width. ResizeObserver in
 * the browser; in jsdom (no RO) it stays at the desktop default of 4. */
function useGridColumns(
  ref: React.RefObject<HTMLElement | null>,
  onWidth: (width: number) => void,
): number {
  const [columns, setColumns] = React.useState(4);
  React.useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      setColumns(columnsForWidth(width));
      onWidth(width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return columns;
}

/**
 * The library grid (UI_DESIGN §2, mockup 4a–4f) — presentational, with a
 * Storybook-friendly data seam. The page (features/library/index.tsx) owns
 * cursor pagination, the client-side title filter and the draft toggle; this
 * component owns the virtualised row grid, skeleton/empty states, and the
 * keyboard surface ("/" → filter, arrows → card focus, Enter → open).
 */
export function LibraryGrid(props: LibraryGridProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const widthRef = React.useRef<HTMLDivElement | null>(null);
  const filterRef = React.useRef<HTMLInputElement | null>(null);
  // Row-height estimate, refreshed on resize: image = 4:3 of the card width.
  const estimateRef = React.useRef(250);
  const onWidth = React.useCallback((width: number) => {
    const columns = columnsForWidth(width);
    const cardWidth = Math.max(
      120,
      (width - GRID_GAP * (columns - 1)) / columns,
    );
    estimateRef.current = Math.round(cardWidth * 0.75 + CARD_BODY);
  }, []);
  const columns = useGridColumns(widthRef, onWidth);

  const rows = React.useMemo(
    () => chunkCards(props.cards, columns),
    [props.cards, columns],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => estimateRef.current,
    overscan: 4,
    getItemKey: (index) => rows[index]?.[0]?.id ?? `row-${index}`,
  });

  // Roving focus (item 7): focusIndex is a FLAT index into props.cards;
  // exactly one card has tabIndex 0, the rest are -1. Enter opens the
  // focused card; focus() + scrollToIndex keep it inside the virtual band.
  const [focusIndex, setFocusIndex] = React.useState(-1);
  const cardRefs = React.useRef<Array<HTMLAnchorElement | null>>([]);

  React.useEffect(() => {
    if (focusIndex >= props.cards.length) {
      setFocusIndex(props.cards.length > 0 ? 0 : -1);
    }
  }, [props.cards.length, focusIndex]);

  React.useEffect(() => {
    if (focusIndex < 0 || focusIndex >= props.cards.length) return;
    const el = cardRefs.current[focusIndex];
    if (el) {
      el.focus();
      return;
    }
    // Off-band card (arrow moved past the mounted rows): bring its row into
    // view, then focus it once the row mounts.
    virtualizer.scrollToIndex(Math.floor(focusIndex / columns), {
      align: "auto",
    });
    const raf = requestAnimationFrame(() => {
      cardRefs.current[focusIndex]?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [focusIndex, columns, props.cards.length, virtualizer]);

  // "/" anywhere (except inside a field) focuses the title filter (item 7).
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target !== null &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      filterRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const filterActive = props.filterQuery.trim() !== "";

  // Infinite scroll: fetch the next page when the sentinel (last visible
  // row) approaches the end. DISABLED while a title filter is active — a
  // filter that matches few loaded rows would otherwise chain-fetch every
  // remaining page; the filter UI shows an explicit "load more" instead.
  const loadMoreRef = React.useRef(props.onLoadMore);
  loadMoreRef.current = props.onLoadMore;
  const virtualItems = virtualizer.getVirtualItems();
  const lastVisibleRow = virtualItems.at(-1)?.index ?? 0;
  React.useEffect(() => {
    if (
      filterActive ||
      !props.hasMore ||
      props.isFetchingMore ||
      rows.length === 0
    ) {
      return;
    }
    if (lastVisibleRow >= rows.length - 2) loadMoreRef.current();
  }, [
    filterActive,
    props.hasMore,
    props.isFetchingMore,
    lastVisibleRow,
    rows.length,
  ]);

  const handleGridKeyDown = (event: React.KeyboardEvent) => {
    const count = props.cards.length;
    if (count === 0) return;
    if (event.key === "Enter") {
      const focused = focusIndex >= 0 ? props.cards[focusIndex] : undefined;
      if (focused !== undefined) {
        event.preventDefault();
        props.onOpen(focused.id);
      }
      return;
    }
    let next: number;
    if (focusIndex < 0) {
      // Nothing selected yet: any arrow lands on the first card.
      next = 0;
    } else {
      next = focusIndex;
      switch (event.key) {
        case "ArrowRight":
          next += 1;
          break;
        case "ArrowLeft":
          next -= 1;
          break;
        case "ArrowDown":
          next += columns;
          break;
        case "ArrowUp":
          next -= columns;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = count - 1;
          break;
        default:
          return;
      }
    }
    event.preventDefault();
    next = Math.max(0, Math.min(count - 1, next));
    virtualizer.scrollToIndex(Math.floor(next / columns), { align: "auto" });
    setFocusIndex(next);
  };

  // One input, two homes: exactly one of the two branches below renders it,
  // so filterRef always points at the field the "/" shortcut should focus.
  const filterInput = (
    <>
      <Input
        ref={filterRef}
        value={props.filterQuery}
        onChange={(event) => props.onFilterChange(event.target.value)}
        placeholder={t("library:filterPlaceholder")}
        aria-label={t("library:filterPlaceholder")}
        className={isMobile ? "h-[42px] pl-9" : "h-7 pr-9 pl-8"}
      />
      <Search
        className={`pointer-events-none absolute inset-y-0 my-auto text-muted-foreground ${
          isMobile ? "left-3 size-4" : "left-2.5 size-3.5"
        }`}
      />
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Screen 4a puts the title filter and the add action in the 56px top
          bar, not in the page header: the bar is the shell's action strip,
          and the header below it is the title only. Publishing both replaces
          the bar's global Add recipe fallback, which is the same button — so
          the bar's contents are unchanged apart from the input arriving to
          its left.

          Desktop only. The phone (4f) has no room for a 280px input beside
          the sidebar trigger and the crumb trail, and does not ask for one:
          it stacks a full-width 42px field under the title instead. Leaving
          the bar unpublished there also restores its own Add recipe button,
          which is the only add affordance on a phone. */}
      {isMobile ? null : (
        <PageActions>
          <div className="relative w-70">
            {filterInput}
            <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center">
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
                /
              </kbd>
            </span>
          </div>
          <Button type="button" size="sm" onClick={props.onCapture}>
            <Plus data-icon="inline-start" />
            {t("common:addRecipe")}
          </Button>
        </PageActions>
      )}

      <header className="mx-auto w-full max-w-(--content-max) px-4 pt-4 pb-3 md:px-6 md:pt-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h1 className="font-display text-xl leading-[1.2] font-medium tracking-tight text-foreground md:text-3xl">
            {t("library:title")}
          </h1>
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            <input
              type="checkbox"
              checked={props.draftsOnly}
              onChange={(event) =>
                props.onDraftsOnlyChange(event.target.checked)
              }
              className="size-4 accent-primary"
            />
            {t("library:draftsOnly")}
          </label>
        </div>
        {/* 4f: the phone stacks the filter under the title as a full-width
            42px field (--control-height-lg), with no "/" hint — there is no
            keyboard to press it on. */}
        {isMobile ? <div className="relative mt-2.5">{filterInput}</div> : null}
        {filterActive && !props.isLoading && props.loadedCount > 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">
            {t("library:filterScope", {
              shown: props.cards.length,
              loaded: props.loadedCount,
            })}
            {props.hasMore ? ` — ${t("library:loadMoreHint")}` : null}
          </p>
        ) : null}
      </header>

      <div
        ref={scrollRef}
        data-scroll-container
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {/* pt-2 is headroom, not spacing: the scroller clips (overflow-y:auto
            computes overflow-x:auto too), so at scrollTop 0 the first row's
            2px hover lift and the top of its shadow were cut off. The header
            gives back the same 8px from its pb, keeping the mockup's 20px
            gap between the title block and the grid. */}
        <div className="mx-auto w-full max-w-(--content-max) px-4 pt-2 pb-10 md:px-6">
          <div ref={widthRef} data-grid-width>
            {props.isLoading ? <SkeletonGrid /> : null}
            {!props.isLoading && props.loadedCount === 0 ? (
              <FirstRunEmpty onCapture={props.onCapture} />
            ) : null}
            {!props.isLoading &&
            props.loadedCount > 0 &&
            props.cards.length === 0 ? (
              <NoMatches
                hasMore={props.hasMore}
                isFetchingMore={props.isFetchingMore}
                onLoadMore={props.onLoadMore}
              />
            ) : null}
            {!props.isLoading && props.cards.length > 0 ? (
              <>
                <div
                  role="grid"
                  aria-label={t("library:gridLabel")}
                  tabIndex={0}
                  onKeyDown={handleGridKeyDown}
                  className="outline-none"
                >
                  <div
                    style={{
                      position: "relative",
                      height: virtualizer.getTotalSize(),
                      width: "100%",
                    }}
                  >
                    {virtualizer.getVirtualItems().map((item) => {
                      const rowCards = rows[item.index] ?? [];
                      return (
                        <div
                          key={item.key}
                          data-index={item.index}
                          data-virtual-row
                          ref={virtualizer.measureElement}
                          className="absolute top-0 left-0 grid w-full gap-x-5 pb-5"
                          style={{
                            transform: `translateY(${item.start}px)`,
                            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                          }}
                        >
                          {rowCards.map((card, col) => {
                            const flatIndex = item.index * columns + col;
                            return (
                              <RecipeCardView
                                key={card.id}
                                card={card}
                                tabIndex={flatIndex === focusIndex ? 0 : -1}
                                onFocus={() => setFocusIndex(flatIndex)}
                                onOpen={props.onOpen}
                                ref={(node) => {
                                  cardRefs.current[flatIndex] = node;
                                }}
                              />
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                </div>
                <GridFooter
                  hasMore={props.hasMore}
                  isFetchingMore={props.isFetchingMore}
                  filterActive={filterActive}
                  onLoadMore={props.onLoadMore}
                />
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

const RecipeCardView = React.forwardRef<
  HTMLAnchorElement,
  {
    card: LibraryCard;
    tabIndex: number;
    onFocus: () => void;
    onOpen: (id: string) => void;
  }
>(function RecipeCardView({ card, tabIndex, onFocus, onOpen }, ref) {
  const { t } = useTranslation();
  const draft = card.state === "draft";
  const numericServings =
    card.servings === null || card.servings.trim() === ""
      ? null
      : Number(card.servings);
  const servingsLabel =
    card.servings === null || card.servings.trim() === ""
      ? null
      : numericServings !== null && Number.isFinite(numericServings)
        ? t("library:servings", { count: numericServings })
        : card.servings;
  return (
    <a
      ref={ref}
      href={`/recipes/${card.id}`}
      tabIndex={tabIndex}
      onFocus={onFocus}
      onClick={(event) => {
        // Modified clicks (new tab, etc.) keep native anchor behavior.
        if (
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        ) {
          return;
        }
        event.preventDefault();
        onOpen(card.id);
      }}
      className="flex flex-col overflow-hidden rounded-xl border border-(--border-subtle) bg-card outline-none [transform:translateY(0)] [transition:var(--transition-card)] hover:border-(--primary-soft-border) hover:shadow-[var(--shadow-md)] hover:[transform:translateY(-2px)] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {/* Fixed 4:3 box: the image loads into reserved space, zero layout
          shift (acceptance). The src is ALWAYS the thumb derivative —
          mainImageThumbUrl, never the full blob.

          after:* is the DS's .bc-recipe__photo::after — a 3px dot grid
          (--texture-grain) at half opacity laid over the whole box. It reads
          as paper tooth on the flat placeholder gradient and takes the
          plastic sheen off a photo; the DS applies it to both, so this does
          too. */}
      <div className="relative aspect-4/3 overflow-hidden bg-gradient-to-br from-(--crumb-750) to-(--crumb-850) after:absolute after:inset-0 after:bg-[image:var(--texture-grain)] after:opacity-50 after:content-[''] after:[background-size:var(--texture-grain-size)]">
        {card.mainImageThumbUrl !== null ? (
          <img
            src={card.mainImageThumbUrl}
            alt={t("library:photoAlt", { title: card.title })}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        ) : (
          <div className="flex size-full items-center justify-center text-(--crumb-600)">
            <Soup aria-hidden className="size-8" />
          </div>
        )}
        {/* .bc-recipe__scrim: the badge sits on the photo, so it gets its own
            ground rather than relying on whatever the thumbnail happens to
            be. Only drawn when there is a badge to carry. */}
        {draft ? (
          <>
            <div className="absolute inset-x-0 bottom-0 z-1 h-[52%] bg-gradient-to-t from-[rgba(12,9,7,0.82)] to-transparent" />
            <div className="absolute bottom-2 left-2 z-2">
              <Badge variant="primary">{t("library:draftBadge")}</Badge>
            </div>
          </>
        ) : null}
      </div>
      {/* Fixed-height body at .bc-recipe__body's metrics: the title reserves
          two lines and the meta row is always 16px, so every card in a row is
          the same height and the virtualizer's row estimate stays exact. */}
      <div className="flex flex-1 flex-col gap-2 px-4 pt-3 pb-4">
        <h3 className="line-clamp-2 min-h-[2.56em] font-display text-lg leading-[1.28] font-medium tracking-tight text-(--text-strong)">
          {card.title}
        </h3>
        {/* .bc-recipe__meta: mono 11px with a 12px glyph, not the body sans —
            the same tally face the inbox and the detail header use. */}
        <p className="flex h-4 items-center gap-1 font-mono text-[11px] text-(--text-muted)">
          {servingsLabel === null ? null : (
            <>
              <Users aria-hidden className="size-3" />
              {servingsLabel}
            </>
          )}
        </p>
      </div>
    </a>
  );
});

function GridFooter({
  hasMore,
  isFetchingMore,
  filterActive,
  onLoadMore,
}: {
  hasMore: boolean;
  isFetchingMore: boolean;
  filterActive: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation();
  if (!hasMore) return null;
  if (!filterActive) {
    // Unfiltered: the sentinel auto-fetches; the spinner marks the fetch.
    return isFetchingMore ? (
      <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        {t("library:fetchingMore")}
      </div>
    ) : null;
  }
  // Filter active: auto-fetch is off (see the sentinel comment), so the
  // user loads pages explicitly — the filter scope stays honest.
  return (
    <div className="flex justify-center pb-6">
      <Button
        type="button"
        variant="outline"
        disabled={isFetchingMore}
        onClick={onLoadMore}
      >
        {isFetchingMore ? (
          <LoaderCircle data-icon="inline-start" className="animate-spin" />
        ) : null}
        {t("library:loadMore")}
      </Button>
    </div>
  );
}

function FirstRunEmpty({ onCapture }: { onCapture: () => void }) {
  const { t } = useTranslation();
  return (
    <Empty className="mt-6 min-h-72 border border-dashed bg-card">
      <EmptyMedia
        variant="default"
        className="size-13 rounded-full border border-border bg-muted text-primary"
      >
        <Soup />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle className="font-display text-xl font-medium">
          {t("library:emptyTitle")}
        </EmptyTitle>
        <EmptyDescription className="max-w-[42ch]">
          {t("library:empty")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" onClick={onCapture}>
          <Plus data-icon="inline-start" />
          {t("library:emptyAction")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}

function NoMatches({
  hasMore,
  isFetchingMore,
  onLoadMore,
}: {
  hasMore: boolean;
  isFetchingMore: boolean;
  onLoadMore: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Empty className="mt-6 min-h-72 border border-dashed bg-card">
      <EmptyMedia
        variant="default"
        className="size-13 rounded-full border border-border bg-muted text-muted-foreground"
      >
        <Search />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle className="font-display text-xl font-medium">
          {t("library:noMatches")}
        </EmptyTitle>
        <EmptyDescription className="max-w-[42ch]">
          {t("library:noMatchesHint")}
        </EmptyDescription>
      </EmptyHeader>
      {hasMore ? (
        <EmptyContent>
          <Button
            type="button"
            variant="outline"
            disabled={isFetchingMore}
            onClick={onLoadMore}
          >
            {isFetchingMore ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            {t("library:loadMore")}
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/** Mockup 4e: grid-shaped skeletons — eight placeholder cards in the same
 * aspect ratio and column layout as real cards, so nothing jumps when the
 * data lands. */
function SkeletonGrid() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-4"
    >
      <span className="sr-only">{t("library:loading")}</span>
      {Array.from({ length: 8 }, (_, index) => (
        <div
          key={index}
          className="overflow-hidden rounded-xl border border-(--border-subtle) bg-card"
        >
          <Skeleton className="aspect-4/3 rounded-none" />
          {/* Same body box as a real card (CARD_BODY): 12/16/16 padding, an
              8px gap, two title lines and a 16px meta row. */}
          <div className="flex flex-col gap-2 px-4 pt-3 pb-4">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-4 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}
