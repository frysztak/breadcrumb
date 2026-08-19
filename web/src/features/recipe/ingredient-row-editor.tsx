import * as React from "react";
import type {
  DraggableAttributes,
  DraggableSyntheticListeners,
} from "@dnd-kit/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  GripVertical,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
} from "lucide-react";

import { api } from "@/trpc/client";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/shared/components/ui/collapsible";
import { Field, FieldLabel } from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";
import {
  InputGroup,
  InputGroupInput,
} from "@/shared/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";
import { useIsMobile } from "@/shared/hooks/use-mobile";

export type IngredientMatchState = "matched" | "unmatched" | "ambiguous";
export type IngredientEditorNamespace = "recipe" | "review";

/** Client-side row shape. `foodName` is display-only; recipe writes persist
 * its `foodId` and match state, while raw text stays visible as provenance. */
export interface EditableIngredient {
  key: string;
  /** Named section heading (2dn.23); null = ungrouped line. Edited by the
   * shared document editor's section heading input. */
  section: string | null;
  quantityMin: string;
  quantityMax: string;
  quantityRaw: string | null;
  unit: string | null;
  foodId: string | null;
  foodName: string;
  prepNote: string;
  rawText: string;
  matchState: IngredientMatchState;
  /** The parser's food string (2dn.22): pre-fill for the 'Create new food'
   * suggestion. Null when the parser never produced one. */
  foodText: string | null;
  /** Near-candidate chips from match_foods (2dn.22), display-only. */
  suggestions: Array<{ id: string; displayName: string }>;
  /** LLM-generated canonical names for zero-candidate lines (breadcrumb-81n):
   * click-to-create chips pre-filled for foods.create. */
  nameSuggestions: string[];
}

export interface UnitOption {
  code: string;
  displayName: string;
}

export interface IngredientSortableProps {
  setNodeRef: (element: HTMLElement | null) => void;
  setActivatorNodeRef: (element: HTMLElement | null) => void;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
  style: React.CSSProperties;
  isDragging: boolean;
}

interface IngredientRowEditorProps {
  id: string;
  ingredient: EditableIngredient;
  units: UnitOption[];
  language: string;
  translationNamespace?: IngredientEditorNamespace;
  onChange: (patch: Partial<EditableIngredient>) => void;
  onRemove: () => void;
  sortable: IngredientSortableProps;
}

/** The shared ingredient row used by review now and the recipe editor later.
 * It deliberately owns food search/creation so both surfaces follow the same
 * closed-unit and canonical-food rules instead of growing copied pickers.
 *
 * Desktop renders one table-like line inside the surrounding Ingredients
 * card (labels live in the card's column header); below 768px the row
 * collapses into a one-line summary that expands into a labelled editor. */
export function IngredientRowEditor({
  id,
  ingredient,
  units,
  language,
  translationNamespace = "review",
  onChange,
  onRemove,
  sortable,
}: IngredientRowEditorProps) {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  // Unmatched rows start open so the thing that needs attention is visible.
  const [open, setOpen] = React.useState(ingredient.matchState !== "matched");
  const ns = `${translationNamespace}:ingredients`;
  const hasUnmatchedFood = ingredient.matchState !== "matched";
  const dragHandle = (
    <button
      ref={sortable.setActivatorNodeRef}
      type="button"
      data-drag-handle
      aria-label={t(`${ns}.move`)}
      className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing md:size-4"
      {...sortable.attributes}
      {...sortable.listeners}
    >
      <GripVertical aria-hidden="true" className="size-4" />
    </button>
  );
  const attachFood = (food: { id: string; displayName: string }) =>
    onChange({
      foodId: food.id,
      foodName: food.displayName,
      matchState: "matched",
      suggestions: [],
      nameSuggestions: [],
    });

  const onFoodTextChange = (foodName: string) =>
    onChange({
      foodId: null,
      foodName,
      matchState: "unmatched",
      suggestions: [],
      nameSuggestions: [],
    });

  const suggestions = (
    <FoodSuggestions
      ingredient={ingredient}
      language={language}
      translationNamespace={translationNamespace}
      onAttach={attachFood}
    />
  );

  const remove = (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={t(`${ns}.remove`)}
      title={t(`${ns}.remove`)}
      onClick={onRemove}
    >
      <Trash2 />
    </Button>
  );

  if (isMobile) {
    const unitDisplay = units.find(
      (unit) => unit.code === ingredient.unit,
    )?.displayName;
    const quantityPart = [ingredient.quantityMin, ingredient.quantityMax]
      .filter((part) => part.trim() !== "")
      .join("–");
    const amountLabel =
      [quantityPart, unitDisplay].filter(Boolean).join(" ") || "—";
    const headline =
      ingredient.foodName !== ""
        ? ingredient.prepNote !== ""
          ? `${ingredient.foodName} · ${ingredient.prepNote}`
          : ingredient.foodName
        : t(`${ns}.unmatched`);

    return (
      <article
        ref={sortable.setNodeRef}
        id={id}
        style={sortable.style}
        className={cn(
          "scroll-mt-6 border-b border-border last:border-b-0",
          sortable.isDragging && "opacity-40",
        )}
      >
        <div className="flex items-start">
          <div className="pt-2.5 pl-1">{dragHandle}</div>
          <div className="min-w-0 flex-1">
            <Collapsible open={open} onOpenChange={setOpen}>
              <CollapsibleTrigger
                render={
                  <button
                    type="button"
                    className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left transition-colors hover:bg-muted/30"
                  />
                }
              >
                {hasUnmatchedFood ? (
                  <AlertTriangle className="size-4 shrink-0 text-(--warning)" />
                ) : (
                  <span className="size-4 shrink-0" />
                )}
                <span className="font-mono text-sm font-medium whitespace-nowrap text-muted-foreground">
                  {amountLabel}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                  {headline}
                </span>
                {open ? (
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                )}
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="flex flex-col gap-3 border-t bg-muted/30 px-3 py-3">
                  <Field>
                    <FieldLabel>{t(`${ns}.columnAmount`)}</FieldLabel>
                    <AmountInputGroup
                      ingredient={ingredient}
                      units={units}
                      translationNamespace={translationNamespace}
                      size="lg"
                      onChange={onChange}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-food`}>
                      {t(`${ns}.food`)}
                    </FieldLabel>
                    <FoodPicker
                      id={`${id}-food`}
                      value={ingredient.foodName}
                      language={language}
                      translationNamespace={translationNamespace}
                      inputClassName={cn(
                        "h-10",
                        hasUnmatchedFood && "border-[color:var(--warning)]",
                      )}
                      onChange={attachFood}
                      onTextChange={onFoodTextChange}
                    />
                  </Field>
                  {suggestions}
                  <Field>
                    <FieldLabel htmlFor={`${id}-prep-note`}>
                      {t(`${ns}.prepNote`)}
                    </FieldLabel>
                    <Input
                      id={`${id}-prep-note`}
                      className="h-10"
                      value={ingredient.prepNote}
                      placeholder={t(`${ns}.prepPlaceholder`)}
                      onChange={(event) =>
                        onChange({ prepNote: event.target.value })
                      }
                    />
                  </Field>
                  <div className="flex items-center justify-between gap-2 border-t pt-3">
                    <SourceCaption
                      ingredient={ingredient}
                      translationNamespace={translationNamespace}
                    />
                    <div className="ml-auto">{remove}</div>
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        </div>
      </article>
    );
  }

  const sourceText =
    ingredient.rawText.trim() !== "" ? ingredient.rawText.trim() : null;

  return (
    <article
      ref={sortable.setNodeRef}
      id={id}
      style={sortable.style}
      className={cn(
        "scroll-mt-6 border-b border-border transition-colors last:border-b-0 hover:bg-muted/30",
        sortable.isDragging && "opacity-40",
      )}
    >
      <div className="grid grid-cols-[20px_200px_1fr_184px_34px] items-start gap-2 px-4 py-2.5">
        <div className="mt-2">{dragHandle}</div>
        <AmountInputGroup
          ingredient={ingredient}
          units={units}
          translationNamespace={translationNamespace}
          onChange={onChange}
        />
        <FoodPicker
          id={`${id}-food`}
          value={ingredient.foodName}
          language={language}
          translationNamespace={translationNamespace}
          ariaLabel={t(`${ns}.food`)}
          onChange={attachFood}
          onTextChange={onFoodTextChange}
        />
        <Input
          aria-label={t(`${ns}.prepNote`)}
          value={ingredient.prepNote}
          placeholder={t(`${ns}.prepPlaceholder`)}
          onChange={(event) => onChange({ prepNote: event.target.value })}
        />
        {remove}
      </div>
      {hasUnmatchedFood || sourceText !== null ? (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-2.5">
          {suggestions}
          <SourceCaption
            ingredient={ingredient}
            translationNamespace={translationNamespace}
            className="ml-auto"
          />
        </div>
      ) : null}
    </article>
  );
}

/** Joined quantity control: one free-typed amount (ranges as "1–2") and a
 * unit select in a single bordered group. No dash or placeholder cue — the
 * range is whatever the user types. */
function AmountInputGroup({
  ingredient,
  units,
  translationNamespace,
  size = "default",
  onChange,
}: {
  ingredient: EditableIngredient;
  units: UnitOption[];
  translationNamespace: IngredientEditorNamespace;
  size?: "default" | "lg";
  onChange: (patch: Partial<EditableIngredient>) => void;
}) {
  const large = size === "lg";

  return (
    <InputGroup
      className={cn(
        large ? "h-10" : "h-8",
        // The unit select sits inside the group; mirror the input focus ring.
        "has-[[data-slot=select-trigger]:focus-visible]:border-ring has-[[data-slot=select-trigger]:focus-visible]:ring-3 has-[[data-slot=select-trigger]:focus-visible]:ring-ring/50",
      )}
    >
      <QuantityInput
        ingredient={ingredient}
        translationNamespace={translationNamespace}
        className={cn(
          "h-full flex-none font-mono font-medium text-right",
          large ? "w-24 text-[15px]" : "w-20 text-[13px]",
        )}
        onChange={onChange}
      />
      <UnitSelect
        ingredient={ingredient}
        units={units}
        translationNamespace={translationNamespace}
        className={cn(
          "h-full min-w-0 flex-1 rounded-l-none border-0 bg-transparent py-0 pr-1.5 pl-2 shadow-none focus-visible:ring-0 data-[size=default]:h-full",
          large && "pl-2.5 text-[15px]",
        )}
        onChange={onChange}
      />
    </InputGroup>
  );
}

const RANGE_SEPARATOR = /[-–—−]/;

/** "100" → { min: "100", max: "" }; "1–2" → { min: "1", max: "2" }. */
function splitRange(text: string): { min: string; max: string } {
  const trimmed = text.trim();
  const separatorIndex = trimmed.search(RANGE_SEPARATOR);
  if (separatorIndex === -1) return { min: trimmed, max: "" };
  return {
    min: trimmed.slice(0, separatorIndex).trim(),
    max: trimmed.slice(separatorIndex + 1).trim(),
  };
}

function joinRange(min: string, max: string): string {
  return max.trim() !== "" ? `${min}–${max}` : min;
}

/** Free-typed quantity. Keeps the raw text locally so a range like "1-"
 * survives while the user is still typing; the parent fields are patched
 * with the parsed min/max on every keystroke. */
function QuantityInput({
  ingredient,
  translationNamespace,
  className,
  onChange,
}: {
  ingredient: EditableIngredient;
  translationNamespace: IngredientEditorNamespace;
  className?: string;
  onChange: (patch: Partial<EditableIngredient>) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = React.useState(() =>
    joinRange(ingredient.quantityMin, ingredient.quantityMax),
  );
  const lastEmitted = React.useRef(
    joinRange(ingredient.quantityMin, ingredient.quantityMax),
  );

  // Sync with the parent only when the change came from outside (attach,
  // add row, ...); our own keystrokes already match what we emitted.
  React.useEffect(() => {
    const joined = joinRange(ingredient.quantityMin, ingredient.quantityMax);
    if (joined !== lastEmitted.current) {
      setText(joined);
      lastEmitted.current = joined;
    }
  }, [ingredient.quantityMin, ingredient.quantityMax]);

  return (
    <InputGroupInput
      aria-label={t(`${translationNamespace}:ingredients.quantity`)}
      value={text}
      className={className}
      onChange={(event) => {
        const raw = event.target.value;
        setText(raw);
        const { min, max } = splitRange(raw);
        lastEmitted.current = joinRange(min, max);
        onChange({ quantityMin: min, quantityMax: max });
      }}
    />
  );
}

function UnitSelect({
  ingredient,
  units,
  translationNamespace,
  className,
  onChange,
}: {
  ingredient: EditableIngredient;
  units: UnitOption[];
  translationNamespace: IngredientEditorNamespace;
  className?: string;
  onChange: (patch: Partial<EditableIngredient>) => void;
}) {
  const { t } = useTranslation();
  const ns = `${translationNamespace}:ingredients`;
  return (
    <Select
      value={ingredient.unit}
      onValueChange={(value) =>
        onChange({ unit: value === null ? null : String(value) })
      }
    >
      <SelectTrigger aria-label={t(`${ns}.unit`)} className={className}>
        <SelectValue placeholder={t(`${ns}.noUnit`)}>
          {/* Base UI renders the selected item's raw VALUE in the trigger
           * (its label store only fills while the popup is open) — map
           * the code back to the display name, never show the key. */}
          {(value) =>
            value === null
              ? t(`${ns}.noUnit`)
              : (units.find((unit) => unit.code === value)?.displayName ??
                value)
          }
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          <SelectItem value={null}>{t(`${ns}.noUnit`)}</SelectItem>
          {units.map((unit) => (
            <SelectItem key={unit.code} value={unit.code}>
              {unit.displayName}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

/** The parser's original wording, shown as a caption instead of an input:
 * the row's editable fields are quantity, food, and preparation. */
function SourceCaption({
  ingredient,
  translationNamespace,
  className,
}: {
  ingredient: EditableIngredient;
  translationNamespace: IngredientEditorNamespace;
  className?: string;
}) {
  const { t } = useTranslation();
  const text =
    ingredient.rawText.trim() !== "" ? ingredient.rawText.trim() : null;
  if (text === null) return null;
  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-2 text-xs text-muted-foreground leading-4",
        className,
      )}
    >
      <span className="shrink-0 text-[10px] font-medium tracking-widest uppercase">
        {t(`${translationNamespace}:ingredients.source`)}
      </span>
      <span className="truncate font-mono">{text}</span>
    </div>
  );
}

/**
 * Click-to-attach suggestions for an unmatched line (2dn.22 + 81n).
 * The suggestion is a HUMAN decision: nothing attaches or creates without
 * the click — the row keeps its unmatched state until then.
 *
 * Three cases:
 *  - lines WITH near candidates: up to 3 chips of existing foods (persisted
 *    by match_foods, zero extra model calls at review time); clicking one
 *    attaches it via the same patch the picker select uses
 *  - lines with ZERO candidates: up to 3 LLM-generated name chips (81n);
 *    clicking one calls the SAME foods.create path the picker uses
 *    (deterministic layers re-run; an existing food comes back and is
 *    attached instead of duplicated)
 *  - neither: one 'Create new food' fallback pre-filled with the parsed
 *    foodText, same foods.create path.
 */
function FoodSuggestions({
  ingredient,
  language,
  translationNamespace,
  onAttach,
}: {
  ingredient: EditableIngredient;
  language: string;
  translationNamespace: IngredientEditorNamespace;
  onAttach: (food: { id: string; displayName: string }) => void;
}) {
  const { t } = useTranslation();
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [creatingName, setCreatingName] = React.useState<string | null>(null);
  const createFood = useMutation(
    api.foods.create.mutationOptions({
      onSuccess: ({ food }) => {
        setCreateError(null);
        setCreatingName(null);
        onAttach(food);
      },
      onError: () => {
        setCreatingName(null);
        setCreateError(t(`${translationNamespace}:foodPicker.createFailed`));
      },
    }),
  );

  const foodText = ingredient.foodText?.trim() ?? "";
  if (
    ingredient.foodId !== null ||
    ingredient.matchState === "matched" ||
    (ingredient.suggestions.length === 0 &&
      ingredient.nameSuggestions.length === 0 &&
      foodText === "")
  ) {
    return null;
  }

  const createNamed = (name: string) => {
    setCreateError(null);
    setCreatingName(name);
    createFood.mutate({ displayName: name, language });
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <p className="flex items-center gap-1.5 text-xs text-(--warning)">
          <AlertTriangle className="size-3.5" />
          {t(`${translationNamespace}:ingredients.noMatchYet`)}:
        </p>
        {ingredient.suggestions.map((food) => (
          <Button
            key={food.id}
            type="button"
            variant="outline"
            size="xs"
            title={t(`${translationNamespace}:ingredients.attach`, {
              name: food.displayName,
            })}
            onClick={() => onAttach(food)}
          >
            <Plus data-icon="inline-start" />
            {food.displayName}
          </Button>
        ))}
        {ingredient.nameSuggestions.map((name) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            size="xs"
            title={t(`${translationNamespace}:foodPicker.create`, { name })}
            disabled={createFood.isPending}
            onClick={() => createNamed(name)}
          >
            {createFood.isPending && creatingName === name ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : (
              <Plus data-icon="inline-start" />
            )}
            {name}
          </Button>
        ))}
        {ingredient.suggestions.length === 0 &&
        ingredient.nameSuggestions.length === 0 ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={createFood.isPending}
            onClick={() => createNamed(foodText)}
          >
            {createFood.isPending && creatingName === foodText ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : (
              <Plus data-icon="inline-start" />
            )}
            {t(`${translationNamespace}:foodPicker.create`, {
              name: foodText,
            })}
          </Button>
        ) : null}
      </div>
      {createError !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {createError}
        </p>
      ) : null}
    </div>
  );
}

function FoodPicker({
  id,
  value,
  language,
  translationNamespace,
  inputClassName,
  ariaLabel,
  onChange,
  onTextChange,
}: {
  id: string;
  value: string;
  language: string;
  translationNamespace: IngredientEditorNamespace;
  inputClassName?: string;
  ariaLabel?: string;
  onChange: (food: { id: string; displayName: string }) => void;
  onTextChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = React.useState(value);
  const [open, setOpen] = React.useState(false);
  const [highlightedIndex, setHighlightedIndex] = React.useState(0);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const listId = React.useId();
  const debouncedQuery = useDebouncedValue(query, 150);
  const currentQuery = query.trim();
  const trimmedQuery = debouncedQuery.trim();
  const queryIsDebouncing = currentQuery !== trimmedQuery;
  const search = useQuery({
    ...api.foods.search.queryOptions({ q: trimmedQuery }),
    enabled: open && trimmedQuery.length > 0,
  });
  // Never let Enter choose results for the previous keystroke while the
  // 150ms debounce catches up; only the current query can be selected.
  const foods = queryIsDebouncing ? [] : (search.data?.items ?? []);
  const isSearching = queryIsDebouncing || search.isFetching;
  const optionCount = foods.length + (currentQuery === "" ? 0 : 1);

  React.useEffect(() => {
    if (!open) setQuery(value);
  }, [open, value]);

  React.useEffect(() => {
    setHighlightedIndex(0);
  }, [debouncedQuery]);

  React.useEffect(() => {
    setHighlightedIndex((current) =>
      Math.min(current, Math.max(optionCount - 1, 0)),
    );
  }, [optionCount]);

  const selectFood = (food: { id: string; displayName: string }) => {
    setQuery(food.displayName);
    setCreateError(null);
    onChange(food);
    setOpen(false);
  };

  const createFood = useMutation(
    api.foods.create.mutationOptions({
      onSuccess: ({ food }) => selectFood(food),
      onError: () =>
        setCreateError(t(`${translationNamespace}:foodPicker.createFailed`)),
    }),
  );

  const createCurrentFood = () => {
    const displayName = query.trim();
    if (displayName === "" || createFood.isPending) return;
    setCreateError(null);
    createFood.mutate({ displayName, language });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setHighlightedIndex((current) =>
        Math.min(current + 1, Math.max(optionCount - 1, 0)),
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setHighlightedIndex((current) => Math.max(current - 1, 0));
      return;
    }
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (event.key === "Enter" && open) {
      event.preventDefault();
      const food = foods[highlightedIndex];
      if (food !== undefined) selectFood(food);
      else createCurrentFood();
    }
  };

  return (
    <div className="relative min-w-0">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        id={id}
        value={query}
        role="combobox"
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={open}
        aria-activedescendant={
          open && optionCount > 0 ? `${listId}-${highlightedIndex}` : undefined
        }
        placeholder={t(`${translationNamespace}:foodPicker.placeholder`)}
        className={cn("pl-8", inputClassName)}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value);
          setCreateError(null);
          setHighlightedIndex(0);
          setOpen(true);
          onTextChange(event.target.value);
        }}
        onKeyDown={onKeyDown}
      />
      {open && currentQuery !== "" ? (
        <div
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-lg border bg-popover p-1 shadow-md"
        >
          {isSearching ? (
            <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />
              {t(`${translationNamespace}:foodPicker.placeholder`)}
            </div>
          ) : null}
          {!isSearching && foods.length === 0 ? (
            <div className="px-2 py-2 text-sm text-muted-foreground">
              {t(`${translationNamespace}:foodPicker.noMatches`)}
            </div>
          ) : null}
          {foods.map((food, index) => (
            <Button
              key={food.id}
              id={`${listId}-${index}`}
              type="button"
              role="option"
              aria-selected={highlightedIndex === index}
              variant="ghost"
              className={cn(
                "h-auto w-full justify-between px-2 py-2 text-left",
                highlightedIndex === index &&
                  "bg-accent text-accent-foreground",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlightedIndex(index)}
              onClick={() => selectFood(food)}
            >
              <span>{food.displayName}</span>
              <span className="text-xs text-muted-foreground">
                {t(`${translationNamespace}:foodPicker.used`, {
                  count: food.usageCount,
                })}
              </span>
            </Button>
          ))}
          <Button
            id={`${listId}-${foods.length}`}
            type="button"
            role="option"
            aria-selected={highlightedIndex === foods.length}
            variant="ghost"
            className={cn(
              "h-auto w-full justify-start px-2 py-2 text-left text-primary",
              highlightedIndex === foods.length &&
                "bg-accent text-accent-foreground",
            )}
            disabled={createFood.isPending}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setHighlightedIndex(foods.length)}
            onClick={createCurrentFood}
          >
            {createFood.isPending ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : (
              <Plus data-icon="inline-start" />
            )}
            {t(`${translationNamespace}:foodPicker.create`, {
              name: query.trim(),
            })}
          </Button>
          {createError !== null ? (
            <p role="alert" className="px-2 py-1 text-xs text-destructive">
              {createError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function useDebouncedValue(value: string, delay: number): string {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const timeout = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timeout);
  }, [delay, value]);
  return debounced;
}
