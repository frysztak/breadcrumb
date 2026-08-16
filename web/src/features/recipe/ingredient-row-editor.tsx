import * as React from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
} from "lucide-react";

import { api } from "@/trpc/client";
import { cn } from "@/shared/lib/utils";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import { Field, FieldLabel } from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";

export type IngredientMatchState = "matched" | "unmatched" | "ambiguous";
export type IngredientEditorNamespace = "recipe" | "review";

/** Client-side row shape. `foodName` is display-only; recipe writes persist
 * its `foodId` and match state, while raw text stays visible as provenance. */
export interface EditableIngredient {
  key: string;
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

interface IngredientRowEditorProps {
  id: string;
  ingredient: EditableIngredient;
  units: UnitOption[];
  language: string;
  translationNamespace?: IngredientEditorNamespace;
  onChange: (patch: Partial<EditableIngredient>) => void;
  onRemove: () => void;
}

/** The shared ingredient row used by review now and the recipe editor later.
 * It deliberately owns food search/creation so both surfaces follow the same
 * closed-unit and canonical-food rules instead of growing copied pickers. */
export function IngredientRowEditor({
  id,
  ingredient,
  units,
  language,
  translationNamespace = "review",
  onChange,
  onRemove,
}: IngredientRowEditorProps) {
  const { t } = useTranslation();
  const hasNoQuantity =
    ingredient.quantityMin.trim() === "" &&
    ingredient.quantityMax.trim() === "";
  const hasUnmatchedFood = ingredient.matchState !== "matched";

  return (
    <article
      id={id}
      className="scroll-mt-6 rounded-xl border border-border bg-card p-3"
    >
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_auto]">
        <div className="grid grid-cols-2 gap-2">
          <Field>
            <FieldLabel htmlFor={`${id}-quantity-min`} className="text-xs">
              {t(`${translationNamespace}:ingredients.quantityMin`)}
            </FieldLabel>
            <Input
              id={`${id}-quantity-min`}
              inputMode="decimal"
              value={ingredient.quantityMin}
              onChange={(event) =>
                onChange({ quantityMin: event.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-quantity-max`} className="text-xs">
              {t(`${translationNamespace}:ingredients.quantityMax`)}
            </FieldLabel>
            <Input
              id={`${id}-quantity-max`}
              inputMode="decimal"
              value={ingredient.quantityMax}
              onChange={(event) =>
                onChange({ quantityMax: event.target.value })
              }
            />
          </Field>
        </div>

        <Field>
          <FieldLabel className="text-xs">
            {t(`${translationNamespace}:ingredients.unit`)}
          </FieldLabel>
          <Select
            value={ingredient.unit}
            onValueChange={(value) =>
              onChange({ unit: value === null ? null : String(value) })
            }
          >
            <SelectTrigger className="w-full">
              <SelectValue
                placeholder={t(`${translationNamespace}:ingredients.noUnit`)}
              >
                {/* Base UI renders the selected item's raw VALUE in the trigger
                 * (its label store only fills while the popup is open) — map
                 * the code back to the display name, never show the key. */}
                {(value) =>
                  value === null
                    ? t(`${translationNamespace}:ingredients.noUnit`)
                    : units.find((unit) => unit.code === value)?.displayName ??
                      value
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={null}>
                  {t(`${translationNamespace}:ingredients.noUnit`)}
                </SelectItem>
                {units.map((unit) => (
                  <SelectItem key={unit.code} value={unit.code}>
                    {unit.displayName}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        <Field>
          <FieldLabel htmlFor={`${id}-food`} className="text-xs">
            {t(`${translationNamespace}:ingredients.food`)}
          </FieldLabel>
          <FoodPicker
            id={`${id}-food`}
            value={ingredient.foodName}
            language={language}
            translationNamespace={translationNamespace}
            onChange={(food) =>
              onChange({
                foodId: food.id,
                foodName: food.displayName,
                matchState: "matched",
                suggestions: [],
                nameSuggestions: [],
              })
            }
            onTextChange={(foodName) =>
              onChange({
                foodId: null,
                foodName,
                matchState: "unmatched",
                suggestions: [],
                nameSuggestions: [],
              })
            }
          />
          <FoodSuggestions
            ingredient={ingredient}
            language={language}
            translationNamespace={translationNamespace}
            onAttach={(food) =>
              onChange({
                foodId: food.id,
                foodName: food.displayName,
                matchState: "matched",
                suggestions: [],
                nameSuggestions: [],
              })
            }
          />
        </Field>

        <Field>
          <FieldLabel htmlFor={`${id}-prep-note`} className="text-xs">
            {t(`${translationNamespace}:ingredients.prepNote`)}
          </FieldLabel>
          <Input
            id={`${id}-prep-note`}
            value={ingredient.prepNote}
            onChange={(event) => onChange({ prepNote: event.target.value })}
          />
        </Field>

        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t(`${translationNamespace}:ingredients.remove`)}
          title={t(`${translationNamespace}:ingredients.remove`)}
          className="self-end"
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>

      <Field className="mt-3">
        <FieldLabel htmlFor={`${id}-raw-text`} className="text-xs">
          {t(`${translationNamespace}:ingredients.rawText`)}
        </FieldLabel>
        <Input
          id={`${id}-raw-text`}
          value={ingredient.rawText}
          className="text-xs text-muted-foreground"
          onChange={(event) => onChange({ rawText: event.target.value })}
        />
        <span className="text-xs text-muted-foreground">
          {ingredient.quantityRaw ??
            t(`${translationNamespace}:ingredients.rawTextHint`)}
        </span>
      </Field>

      {hasNoQuantity || hasUnmatchedFood ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {hasNoQuantity ? (
            <Badge
              variant="outline"
              className="border-[color:var(--warning)] text-[color:var(--warning)]"
            >
              <AlertTriangle data-icon="inline-start" />
              {t(`${translationNamespace}:ingredients.noQuantity`)}
            </Badge>
          ) : null}
          {hasUnmatchedFood ? (
            <Badge
              variant="outline"
              className={cn(
                "border-[color:var(--warning)] text-[color:var(--warning)]",
                ingredient.matchState === "ambiguous" &&
                  "border-[color:var(--info)] text-[color:var(--info)]",
              )}
            >
              <AlertTriangle data-icon="inline-start" />
              {t(
                `${translationNamespace}:ingredients.${
                  ingredient.matchState === "ambiguous"
                    ? "ambiguous"
                    : "unmatched"
                }`,
              )}
            </Badge>
          ) : null}
        </div>
      ) : null}
    </article>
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
    <div className="mt-2 flex flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">
        {t(`${translationNamespace}:ingredients.suggestions`)}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {ingredient.suggestions.map((food) => (
          <Button
            key={food.id}
            type="button"
            variant="outline"
            size="sm"
            title={t(`${translationNamespace}:ingredients.attach`, {
              name: food.displayName,
            })}
            onClick={() => onAttach(food)}
          >
            {food.displayName}
          </Button>
        ))}
        {ingredient.nameSuggestions.map((name) => (
          <Button
            key={name}
            type="button"
            variant="outline"
            size="sm"
            className="text-primary"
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
            size="sm"
            className="text-primary"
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
  onChange,
  onTextChange,
}: {
  id: string;
  value: string;
  language: string;
  translationNamespace: IngredientEditorNamespace;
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
    <div className="relative">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        id={id}
        value={query}
        role="combobox"
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded={open}
        aria-activedescendant={
          open && optionCount > 0 ? `${listId}-${highlightedIndex}` : undefined
        }
        placeholder={t(`${translationNamespace}:foodPicker.placeholder`)}
        className="pl-8"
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
