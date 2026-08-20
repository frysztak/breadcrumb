import * as React from "react";
import { useTranslation } from "react-i18next";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type OnChangeFn,
  type RowSelectionState,
} from "@tanstack/react-table";
import {
  Check,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
  Utensils,
} from "lucide-react";

import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { Checkbox } from "@/shared/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/components/ui/dropdown-menu";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import { Input } from "@/shared/components/ui/input";
import { Skeleton } from "@/shared/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/components/ui/table";

export type FoodDataState = "complete" | "partial" | "missing";

/** One food database row (the projection foods.list returns). */
export interface FoodRow {
  id: string;
  displayName: string;
  language: string;
  dataState: FoodDataState;
  usageCount: number;
  hasNutrition: boolean;
}

/** Badge tone per data_state (UI_DESIGN §9.3): complete is the healthy
 * default, partial/missing are call-outs, missing is the loudest. */
export function dataStateBadgeVariant(
  state: FoodDataState,
): "secondary" | "outline" | "destructive" {
  switch (state) {
    case "complete":
      return "secondary";
    case "partial":
      return "outline";
    case "missing":
      return "destructive";
  }
}

/** Localised data_state labels, keyed literally (no dynamic t() keys — the
 * i18next lint rule wants statically analysable keys). */
const DATA_STATE_LABELS = {
  complete: "foods:stateComplete",
  partial: "foods:statePartial",
  missing: "foods:stateMissing",
} as const;

export interface FoodsTableProps {
  /** Loaded rows, newest first (server order; the table never re-sorts). */
  rows: FoodRow[];
  isLoading: boolean;
  /** Rows loaded so far BEFORE any client-side trimming — honest filter copy. */
  loadedCount: number;
  /** Admin gate: checkboxes, merge, and delete entry points render ONLY for
   * admins (UI_DESIGN §9.3 — these actions have instance-wide blast radius). */
  isAdmin: boolean;
  selection: RowSelectionState;
  onSelectionChange: OnChangeFn<RowSelectionState>;
  /** "Merge into…" pick-target mode: this row is the source, the user is
   * choosing the winner by clicking another row. */
  mergingSourceId: string | null;
  onPickMergeTarget: (id: string) => void;
  onCancelPickMergeTarget: () => void;
  /** Row whose name is being edited inline (one at a time). */
  renameTargetId: string | null;
  onRenameStart: (id: string) => void;
  onRenameCancel: () => void;
  onRenameCommit: (id: string, value: string) => void;
  onOpenDetail: (id: string) => void;
  onMergeInto: (id: string) => void;
  onDelete: (id: string) => void;
}

/** Column widths in rem, kept in one place so the header/body colgroups
 * cannot drift apart. */
const COL_WIDTHS = {
  checkbox: 2.75,
  name: 34,
  language: 7,
  state: 10,
  usage: 7,
  nutrition: 9,
  actions: 4,
} as const;

/**
 * The food database table (UI_DESIGN §9.3, breadcrumb-raz.26) — presentational,
 * with a Storybook-friendly data seam. The page (index.tsx) owns pagination,
 * facets, the rename mutation and the merge flow; this component owns the
 * table structure, inline-rename editing state, row selection and row actions.
 * Column contract (issue): display name, language, data_state badge, usage
 * count, has-nutrition indicator. Aliases NEVER render in the name column —
 * they are match targets, not names (the detail drawer shows them).
 */
export function FoodsTable(props: FoodsTableProps) {
  const { t } = useTranslation();

  const columns = React.useMemo<ColumnDef<FoodRow>[]>(() => {
    const cols: ColumnDef<FoodRow>[] = [];
    if (props.isAdmin) {
      cols.push({
        id: "select",
        // No select-all: merge is binary and selection is capped at two,
        // so bulk selection would only ever get silently clamped (raz.26
        // review). The header stays empty to keep the column aligned.
        header: () => null,
        cell: ({ row }) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
            aria-label={t("foods:selection.selectRow", {
              name: row.original.displayName,
            })}
          />
        ),
        size: COL_WIDTHS.checkbox,
      });
    }
    cols.push(
      {
        id: "displayName",
        header: () => t("foods:column.name"),
        cell: ({ row }) => (
          <NameCell
            row={row.original}
            editing={props.renameTargetId === row.original.id}
            onRenameStart={props.onRenameStart}
            onRenameCancel={props.onRenameCancel}
            onRenameCommit={props.onRenameCommit}
          />
        ),
        size: COL_WIDTHS.name,
      },
      {
        id: "language",
        header: () => t("foods:column.language"),
        cell: ({ row }) => (
          <span className="font-mono text-xs tracking-wide text-muted-foreground uppercase">
            {row.original.language}
          </span>
        ),
        size: COL_WIDTHS.language,
      },
      {
        id: "dataState",
        header: () => t("foods:column.state"),
        cell: ({ row }) => (
          <Badge variant={dataStateBadgeVariant(row.original.dataState)}>
            {t(DATA_STATE_LABELS[row.original.dataState])}
          </Badge>
        ),
        size: COL_WIDTHS.state,
      },
      {
        id: "usageCount",
        header: () => t("foods:column.usage"),
        cell: ({ row }) => (
          <button
            type="button"
            onClick={() => props.onOpenDetail(row.original.id)}
            className="rounded-sm font-mono text-xs text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
            title={t("foods:usageCount", { count: row.original.usageCount })}
          >
            {t("foods:usageCount", { count: row.original.usageCount })}
          </button>
        ),
        size: COL_WIDTHS.usage,
      },
      {
        id: "hasNutrition",
        header: () => t("foods:column.nutrition"),
        cell: ({ row }) =>
          row.original.hasNutrition ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Check className="size-3.5 text-primary" />
              {t("foods:hasNutritionYes")}
            </span>
          ) : (
            <span className="text-xs text-muted-foreground/60">
              {t("foods:hasNutritionNo")}
            </span>
          ),
        size: COL_WIDTHS.nutrition,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">{t("foods:details")}</span>,
        cell: ({ row }) => (
          <RowActions
            row={row.original}
            isAdmin={props.isAdmin}
            onOpenDetail={props.onOpenDetail}
            onMergeInto={props.onMergeInto}
            onDelete={props.onDelete}
          />
        ),
        size: COL_WIDTHS.actions,
      },
    );
    return cols;
  }, [
    props.isAdmin,
    props.onDelete,
    props.onMergeInto,
    props.onOpenDetail,
    props.onRenameCancel,
    props.onRenameCommit,
    props.onRenameStart,
    props.renameTargetId,
    t,
  ]);

  const table = useReactTable({
    data: props.rows,
    columns,
    state: { rowSelection: props.selection },
    onRowSelectionChange: props.onSelectionChange,
    enableRowSelection: props.isAdmin,
    getRowId: (row) => row.id,
    getCoreRowModel: getCoreRowModel(),
    // Column sizes are rem-based; TanStack's default minSize is 20 (px),
    // which would clamp every one of our sub-20rem widths to 20rem.
    defaultColumn: { minSize: 0 },
  });

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <Table className="[&_td]:py-2.5 [&_th]:h-9">
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <tr key={group.id} className="bg-muted/40">
              {group.headers.map((header) => (
                <TableHead
                  key={header.id}
                  style={{ width: `${header.column.getSize()}rem` }}
                  className="text-xs"
                >
                  {header.isPlaceholder
                    ? null
                    : flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )}
                </TableHead>
              ))}
            </tr>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => {
            const source = props.mergingSourceId === row.original.id;
            const pickable = props.mergingSourceId !== null && !source;
            return (
              <TableRow
                key={row.id}
                data-state={
                  row.getIsSelected() || source ? "selected" : undefined
                }
                className={pickable ? "cursor-pointer" : undefined}
                onClick={(event) => {
                  // Row click picks the merge winner — but never swallow
                  // clicks on interactive cells (rename, menus, checkboxes).
                  if (!pickable) return;
                  const target = event.target as HTMLElement | null;
                  if (
                    target !== null &&
                    target.closest("button, input, a") !== null
                  ) {
                    return;
                  }
                  props.onPickMergeTarget(row.original.id);
                }}
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell key={cell.id}>
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

/** The inline-rename cell (issue item 2): click to edit, Enter/blur commit,
 * Esc cancels. The mutation + optimistic update live in the page; this cell
 * only reports intent. */
function NameCell({
  row,
  editing,
  onRenameStart,
  onRenameCancel,
  onRenameCommit,
}: {
  row: FoodRow;
  editing: boolean;
  onRenameStart: (id: string) => void;
  onRenameCancel: () => void;
  onRenameCommit: (id: string, value: string) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = React.useState(row.displayName);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (editing) {
      setValue(row.displayName);
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing, row.displayName]);

  if (!editing) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="max-w-full justify-start px-2 -mx-2 text-left"
        onClick={() => onRenameStart(row.id)}
        aria-label={t("foods:renameAria", { name: row.displayName })}
        title={t("foods:renameAria", { name: row.displayName })}
      >
        <span className="truncate font-medium">{row.displayName}</span>
        <Pencil
          data-icon="inline-end"
          className="shrink-0 opacity-40 group-hover/button:opacity-80"
        />
      </Button>
    );
  }

  const commit = () => {
    const trimmed = value.trim();
    if (trimmed === "" || trimmed === row.displayName) {
      onRenameCancel();
      return;
    }
    onRenameCommit(row.id, trimmed);
  };

  return (
    <Input
      ref={inputRef}
      data-rename-input
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          setValue(row.displayName);
          onRenameCancel();
        }
      }}
      onBlur={commit}
      aria-label={t("foods:renameAria", { name: row.displayName })}
      title={t("foods:renameHint")}
      className="h-8 max-w-full"
    />
  );
}

function RowActions({
  row,
  isAdmin,
  onOpenDetail,
  onMergeInto,
  onDelete,
}: {
  row: FoodRow;
  isAdmin: boolean;
  onOpenDetail: (id: string) => void;
  onMergeInto: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("foods:rowMenuLabel", { name: row.displayName })}
          >
            <MoreHorizontal />
          </Button>
        }
      />
      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => onOpenDetail(row.id)}>
          {t("foods:details")}
        </DropdownMenuItem>
        {/* Admin-only and HIDDEN, not disabled (issue: hide rather than
            fail on click). */}
        {isAdmin ? (
          <DropdownMenuItem onClick={() => onMergeInto(row.id)}>
            {t("foods:mergeInto")}
          </DropdownMenuItem>
        ) : null}
        {isAdmin && row.usageCount === 0 ? (
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onDelete(row.id)}
          >
            <Trash2 />
            {t("foods:delete")}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Empty state 1 (issue item 5): a fresh instance with no foods at all. */
export function FoodsEmptyState() {
  const { t } = useTranslation();
  return (
    <Empty className="mt-6 min-h-72 border border-dashed bg-card">
      <EmptyMedia
        variant="default"
        className="size-13 rounded-full border border-border bg-muted text-primary"
      >
        <Utensils />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle className="font-display text-xl font-medium">
          {t("foods:emptyTitle")}
        </EmptyTitle>
        <EmptyDescription className="max-w-[56ch]">
          {t("foods:empty")}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Empty state 2 (issue item 5): rows exist, the filters match nothing. */
export function FoodsFilterEmptyState() {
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
          {t("foods:noMatches")}
        </EmptyTitle>
        <EmptyDescription className="max-w-[42ch]">
          {t("foods:noMatchesHint")}
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

/** Skeleton rows for the first load (mirrors the real row layout so nothing
 * jumps when data lands). */
export function FoodsTableSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <span className="sr-only">{t("foods:loading")}</span>
      <div className="flex flex-col">
        {Array.from({ length: 8 }, (_, i) => (
          <div
            key={i}
            className="flex items-center gap-6 border-b border-border px-3 py-2.5 last:border-0"
          >
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-8" />
            <Skeleton className="h-4 w-20" />
            <Skeleton className="h-3 w-10" />
            <Skeleton className="h-3 w-12" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Footer under the table: explicit load-more while a name filter is active
 * (auto-fetch is disabled then, same contract as the library grid), and a
 * spinner when the sentinel is fetching the next page. */
export function FoodsTableFooter({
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
    return isFetchingMore ? (
      <div className="flex items-center justify-center gap-2 py-4 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        {t("foods:fetchingMore")}
      </div>
    ) : null;
  }
  return (
    <div className="flex justify-center py-4">
      <Button
        type="button"
        variant="outline"
        disabled={isFetchingMore}
        onClick={onLoadMore}
      >
        {isFetchingMore ? (
          <LoaderCircle data-icon="inline-start" className="animate-spin" />
        ) : null}
        {t("foods:loadMore")}
      </Button>
    </div>
  );
}
