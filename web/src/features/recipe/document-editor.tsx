import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  GripVertical,
  LoaderCircle,
  Minus,
  Plus,
  Search,
  Trash2,
} from "lucide-react";

import { api } from "@/trpc/client";
import { Alert, AlertDescription } from "@/shared/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/components/ui/alert-dialog";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardAction,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";
import { Textarea } from "@/shared/components/ui/textarea";
import {
  IngredientRowEditor,
  type EditableIngredient,
  type UnitOption,
} from "./ingredient-row-editor";
import { contiguousSectionRuns, normaliseSection } from "./recipe-document";

export type EditorNamespace = "recipe" | "review";
export type RecipeValidationError =
  "title" | "servings" | "ingredientText" | "stepText";

export interface RecipeDocumentDraft {
  title: string;
  servings: string;
  language: string;
  notes: string;
  tags: string[];
  steps: Array<{ key: string; text: string; section: string | null }>;
  ingredients: EditableIngredient[];
}

interface RecipeDocumentEditorProps {
  draft: RecipeDocumentDraft;
  units: UnitOption[];
  namespace: EditorNamespace;
  idPrefix: string;
  validationError: RecipeValidationError | null;
  beforeFields?: React.ReactNode;
  onDraftChange: (patch: Partial<RecipeDocumentDraft>) => void;
  onIngredientChange: (key: string, patch: Partial<EditableIngredient>) => void;
  onIngredientRemove: (key: string) => void;
  onAddIngredient: (section?: string | null) => void;
}

/**
 * The editable document fields shared by review and the regular recipe
 * editor. Review adds a source peek, missing-data summary, and its own save
 * actions around this component; the ordinary editor adds image controls.
 */
export function RecipeDocumentEditor({
  draft,
  units,
  namespace,
  idPrefix,
  validationError,
  beforeFields,
  onDraftChange,
  onIngredientChange,
  onIngredientRemove,
  onAddIngredient,
}: RecipeDocumentEditorProps) {
  const { t } = useTranslation();
  const updateSteps = (steps: RecipeDocumentDraft["steps"]) =>
    onDraftChange({ steps });
  const [draggedIngredientKey, setDraggedIngredientKey] = React.useState<
    string | null
  >(null);
  const ingredientRuns = contiguousSectionRuns(draft.ingredients);
  const moveIngredient = (fromKey: string, toKey: string) => {
    const next = moveSectionedRow(draft.ingredients, fromKey, toKey);
    if (next !== null) onDraftChange({ ingredients: next });
  };
  const unmatchedCount = draft.ingredients.filter(
    (ingredient) => ingredient.matchState !== "matched",
  ).length;
  const ingredientNs = `${namespace}:ingredients`;

  return (
    <div className="flex flex-col gap-5">
      {validationError !== null ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription>
            {t(`${namespace}:validation.${validationError}`)}
          </AlertDescription>
        </Alert>
      ) : null}

      {beforeFields}

      <FieldGroup>
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-title`}>
            {t(`${namespace}:fields.title`)}
          </FieldLabel>
          <Input
            id={`${idPrefix}-title`}
            value={draft.title}
            aria-invalid={validationError === "title"}
            onChange={(event) => onDraftChange({ title: event.target.value })}
          />
        </Field>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field data-invalid={validationError === "servings"}>
            <FieldLabel htmlFor={`${idPrefix}-servings`}>
              {t(`${namespace}:fields.servings`)}
            </FieldLabel>
            <Input
              id={`${idPrefix}-servings`}
              value={draft.servings}
              aria-invalid={validationError === "servings"}
              onChange={(event) =>
                onDraftChange({ servings: event.target.value })
              }
            />
          </Field>
          <Field>
            <FieldLabel>{t(`${namespace}:fields.language`)}</FieldLabel>
            <Select
              value={draft.language}
              onValueChange={(value) =>
                onDraftChange({ language: String(value ?? "") })
              }
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {/* Base UI renders the selected item's raw VALUE in the
                   * trigger — map the code back to the translated label. */}
                  {(value) =>
                    value === "en" || value === "pl"
                      ? t(
                          `${namespace}:fields.${
                            value === "en" ? "languageEn" : "languagePl"
                          }`,
                        )
                      : value
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="en">
                    {t(`${namespace}:fields.languageEn`)}
                  </SelectItem>
                  <SelectItem value="pl">
                    {t(`${namespace}:fields.languagePl`)}
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </div>
      </FieldGroup>

      <section>
        <Card className="gap-0">
          <CardHeader className="px-4 pb-3">
            <CardTitle>{t(`${ingredientNs}.heading`)}</CardTitle>
            <CardAction>
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="hidden md:inline">
                  {t(`${ingredientNs}.lines`, {
                    count: draft.ingredients.length,
                  })}
                </span>
                {unmatchedCount > 0 ? (
                  <Badge
                    variant="outline"
                    className="border-(--warning) text-(--warning)"
                  >
                    <AlertTriangle data-icon="inline-start" />
                    {t(`${ingredientNs}.toMatch`, { count: unmatchedCount })}
                  </Badge>
                ) : null}
              </div>
            </CardAction>
          </CardHeader>
          <div className="hidden md:grid grid-cols-[200px_1fr_184px_34px] gap-2 border-b border-border px-4 pb-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
            <div>{t(`${ingredientNs}.columnAmount`)}</div>
            <div>{t(`${ingredientNs}.food`)}</div>
            <div>{t(`${ingredientNs}.columnPreparation`)}</div>
            <div />
          </div>
          <div>
            {ingredientRuns.map((run) => (
              <React.Fragment key={`ingredient-run-${run.start}`}>
                {run.section !== null ? (
                  <SectionHeadingEditor
                    namespace={namespace}
                    kind="ingredients"
                    section={run.section}
                    onChange={(section) =>
                      onDraftChange({
                        ingredients: updateSectionRange(
                          draft.ingredients,
                          run.start,
                          run.end,
                          section,
                        ),
                      })
                    }
                    onRemove={() =>
                      onDraftChange({
                        ingredients: updateSectionRange(
                          draft.ingredients,
                          run.start,
                          run.end,
                          null,
                        ),
                      })
                    }
                  />
                ) : null}
                {run.items.map((ingredient) => (
                  <IngredientRowEditor
                    key={ingredient.key}
                    id={`${idPrefix}-ingredient-${ingredient.key}`}
                    ingredient={ingredient}
                    units={units}
                    language={draft.language}
                    translationNamespace={namespace}
                    onChange={(patch) =>
                      onIngredientChange(ingredient.key, patch)
                    }
                    onRemove={() => onIngredientRemove(ingredient.key)}
                    draggable
                    onDragStart={() => setDraggedIngredientKey(ingredient.key)}
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={() => {
                      if (draggedIngredientKey !== null) {
                        moveIngredient(draggedIngredientKey, ingredient.key);
                      }
                      setDraggedIngredientKey(null);
                    }}
                    onDragEnd={() => setDraggedIngredientKey(null)}
                  />
                ))}
              </React.Fragment>
            ))}
          </div>
          <CardFooter className="flex flex-wrap gap-2 px-4 py-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                onAddIngredient(ingredientRuns.at(-1)?.section ?? null)
              }
            >
              <Plus data-icon="inline-start" />
              {t(`${ingredientNs}.add`)}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => onAddIngredient("")}
            >
              <Plus data-icon="inline-start" />
              {t(`${ingredientNs}.addSection`)}
            </Button>
          </CardFooter>
        </Card>
      </section>

      <StepsEditor
        id={`${idPrefix}-steps`}
        namespace={namespace}
        steps={draft.steps}
        onChange={updateSteps}
      />

      <TagEditor
        namespace={namespace}
        tags={draft.tags}
        onChange={(tags) => onDraftChange({ tags })}
      />

      <Field>
        <FieldLabel htmlFor={`${idPrefix}-notes`}>
          {t(`${namespace}:fields.notes`)}
        </FieldLabel>
        <Textarea
          id={`${idPrefix}-notes`}
          value={draft.notes}
          onChange={(event) => onDraftChange({ notes: event.target.value })}
        />
      </Field>
    </div>
  );
}

function StepsEditor({
  id,
  namespace,
  steps,
  onChange,
}: {
  id: string;
  namespace: EditorNamespace;
  steps: RecipeDocumentDraft["steps"];
  onChange: (steps: RecipeDocumentDraft["steps"]) => void;
}) {
  const { t } = useTranslation();
  const [draggedKey, setDraggedKey] = React.useState<string | null>(null);
  const runs = contiguousSectionRuns(steps);
  const move = (fromKey: string, toKey: string) => {
    const next = moveSectionedRow(steps, fromKey, toKey);
    if (next !== null) onChange(next);
  };

  return (
    <section id={id}>
      <h2 className="text-sm font-semibold text-foreground">
        {t(`${namespace}:steps.title`, { count: steps.length })}
      </h2>
      <div className="mt-3 flex flex-col gap-3">
        {runs.map((run) => (
          <React.Fragment key={`step-run-${run.start}`}>
            {run.section !== null ? (
              <SectionHeadingEditor
                namespace={namespace}
                kind="steps"
                section={run.section}
                onChange={(section) =>
                  onChange(
                    updateSectionRange(steps, run.start, run.end, section),
                  )
                }
                onRemove={() =>
                  onChange(updateSectionRange(steps, run.start, run.end, null))
                }
              />
            ) : null}
            {run.items.map((step, itemIndex) => {
              const index = run.start + itemIndex;
              return (
                <div
                  key={step.key}
                  draggable
                  className="flex items-start gap-2 rounded-xl border bg-card p-3"
                  onDragStart={() => setDraggedKey(step.key)}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={() => {
                    if (draggedKey !== null) move(draggedKey, step.key);
                    setDraggedKey(null);
                  }}
                  onDragEnd={() => setDraggedKey(null)}
                >
                  <GripVertical
                    aria-label={t(`${namespace}:steps.move`)}
                    className="mt-2 size-4 shrink-0 text-muted-foreground"
                  />
                  <span className="mt-1.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-xs text-muted-foreground">
                    {index + 1}
                  </span>
                  <Textarea
                    value={step.text}
                    placeholder={t(`${namespace}:steps.placeholder`)}
                    onChange={(event) =>
                      onChange(
                        steps.map((candidate) =>
                          candidate.key === step.key
                            ? { ...candidate, text: event.target.value }
                            : candidate,
                        ),
                      )
                    }
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t(`${namespace}:steps.remove`)}
                    title={t(`${namespace}:steps.remove`)}
                    onClick={() =>
                      onChange(
                        steps.filter((candidate) => candidate.key !== step.key),
                      )
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              );
            })}
          </React.Fragment>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            onChange([
              ...steps,
              {
                key: `new-${crypto.randomUUID()}`,
                text: "",
                section: steps.at(-1)?.section ?? null,
              },
            ])
          }
        >
          <Plus data-icon="inline-start" />
          {t(`${namespace}:steps.add`)}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            onChange([
              ...steps,
              { key: `new-${crypto.randomUUID()}`, text: "", section: "" },
            ])
          }
        >
          <Plus data-icon="inline-start" />
          {t(`${namespace}:steps.addSection`)}
        </Button>
      </div>
    </section>
  );
}

function SectionHeadingEditor({
  namespace,
  kind,
  section,
  onChange,
  onRemove,
}: {
  namespace: EditorNamespace;
  kind: "ingredients" | "steps";
  section: string;
  onChange: (section: string) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const headingNs = `${namespace}:${kind}`;
  return (
    <div className="flex items-center gap-2 border-t px-4 pt-3">
      <Input
        value={section}
        maxLength={200}
        aria-label={t(`${headingNs}.headingPlaceholder`)}
        placeholder={t(`${headingNs}.headingPlaceholder`)}
        className="max-w-md font-semibold"
        onChange={(event) => onChange(event.target.value)}
        onBlur={() => {
          const normalized = normaliseSection(section);
          if (normalized !== section) onChange(normalized ?? "");
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t(`${headingNs}.removeSection`)}
        title={t(`${headingNs}.removeSection`)}
        onClick={onRemove}
      >
        <Minus />
      </Button>
    </div>
  );
}

function updateSectionRange<T extends { section: string | null }>(
  items: T[],
  start: number,
  end: number,
  section: string | null,
): T[] {
  return items.map((item, index) =>
    index >= start && index < end ? { ...item, section } : item,
  );
}

function moveSectionedRow<T extends { key: string; section: string | null }>(
  items: T[],
  fromKey: string,
  toKey: string,
): T[] | null {
  const from = items.findIndex((item) => item.key === fromKey);
  const to = items.findIndex((item) => item.key === toKey);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return null;
  const insertionIndex = from < to ? to - 1 : to;
  next.splice(insertionIndex, 0, { ...moved, section: items[to]!.section });
  return next;
}

function TagEditor({
  namespace,
  tags,
  onChange,
}: {
  namespace: EditorNamespace;
  tags: string[];
  onChange: (tags: string[]) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  const debouncedQuery = useDebouncedValue(query, 150);
  const queryIsDebouncing = query.trim() !== debouncedQuery.trim();
  const tagQuery = useQuery({
    ...api.tags.list.queryOptions({
      q: debouncedQuery.trim() || undefined,
      // Autocomplete surface: the router default (40) is sized for the
      // Phase 2 management screen.
      limit: 12,
    }),
    enabled: open && !queryIsDebouncing,
  });
  const suggestions = (
    queryIsDebouncing ? [] : (tagQuery.data?.items ?? [])
  ).filter(
    (tag) =>
      !tags.some(
        (name) =>
          name.localeCompare(tag.name, undefined, { sensitivity: "accent" }) ===
          0,
      ),
  );
  const add = (name: string) => {
    const trimmed = name.trim();
    if (
      trimmed === "" ||
      tags.some(
        (tag) =>
          tag.localeCompare(trimmed, undefined, { sensitivity: "accent" }) ===
          0,
      )
    ) {
      setQuery("");
      return;
    }
    onChange([...tags, trimmed]);
    setQuery("");
    setOpen(false);
  };

  return (
    <section>
      <h2 className="text-sm font-semibold text-foreground">
        {t(`${namespace}:tags.title`)}
      </h2>
      <div className="mt-3 flex flex-wrap gap-2">
        {tags.map((tag) => (
          <Badge key={tag} variant="outline" className="gap-1 pr-1">
            {tag}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t(`${namespace}:tags.remove`, { name: tag })}
              title={t(`${namespace}:tags.remove`, { name: tag })}
              onClick={() =>
                onChange(tags.filter((candidate) => candidate !== tag))
              }
            >
              <Minus />
            </Button>
          </Badge>
        ))}
      </div>
      <div className="relative mt-3 max-w-md">
        <Search
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <Input
          value={query}
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={open}
          placeholder={t(`${namespace}:tags.placeholder`)}
          className="pl-8"
          onFocus={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add(suggestions[0]?.name ?? query);
            }
            if (event.key === "Escape") setOpen(false);
          }}
        />
        {open ? (
          <div
            id={listId}
            role="listbox"
            className="absolute z-20 mt-1 w-full rounded-lg border bg-popover p-1 shadow-md"
          >
            {queryIsDebouncing || tagQuery.isFetching ? (
              <div className="flex items-center gap-2 px-2 py-2 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
                {t(`${namespace}:tags.add`)}
              </div>
            ) : null}
            {!queryIsDebouncing &&
            !tagQuery.isFetching &&
            suggestions.length === 0 ? (
              <p className="px-2 py-2 text-sm text-muted-foreground">
                {t(`${namespace}:tags.noMatches`)}
              </p>
            ) : null}
            {suggestions.map((tag) => (
              <Button
                key={tag.id}
                type="button"
                role="option"
                variant="ghost"
                className="h-auto w-full justify-start px-2 py-2 text-left"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(tag.name)}
              >
                {tag.name}
              </Button>
            ))}
            {query.trim() !== "" ? (
              <Button
                type="button"
                role="option"
                variant="ghost"
                className="h-auto w-full justify-start px-2 py-2 text-left text-primary"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => add(query)}
              >
                <Plus data-icon="inline-start" />
                {t(`${namespace}:tags.create`, { name: query.trim() })}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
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

export function UnsavedNavigationGuard({
  isDirty,
  title,
  description,
  stayLabel,
  leaveLabel,
}: {
  isDirty: boolean;
  title: string;
  description: string;
  stayLabel: string;
  leaveLabel: string;
}) {
  const shouldBlock = React.useCallback(() => isDirty, [isDirty]);
  const blocker = useBlocker({
    shouldBlockFn: shouldBlock,
    enableBeforeUnload: isDirty,
    withResolver: true,
  });
  return (
    <UnsavedChangesDialog
      open={blocker.status === "blocked"}
      onStay={() => blocker.reset?.()}
      onLeave={() => blocker.proceed?.()}
      onOpenChange={(open) => {
        if (!open && blocker.status === "blocked") blocker.reset();
      }}
      title={title}
      description={description}
      stayLabel={stayLabel}
      leaveLabel={leaveLabel}
    />
  );
}

export function UnsavedChangesDialog({
  open,
  onStay,
  onLeave,
  onOpenChange,
  title,
  description,
  stayLabel,
  leaveLabel,
}: {
  open: boolean;
  onStay: () => void;
  onLeave: () => void;
  onOpenChange?: (open: boolean) => void;
  title: string;
  description: string;
  stayLabel: string;
  leaveLabel: string;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onStay}>{stayLabel}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onLeave}>
            {leaveLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
