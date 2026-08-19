import * as React from "react";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type DraggableAttributes,
  type DraggableSyntheticListeners,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery } from "@tanstack/react-query";
import { useBlocker } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  Check,
  GripVertical,
  LoaderCircle,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react";

import { api } from "@/trpc/client";
import { cn } from "@/shared/lib/utils";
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
  type IngredientSortableProps,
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

interface SectionDragHandleProps {
  setActivatorNodeRef: (element: HTMLElement | null) => void;
  attributes: DraggableAttributes;
  listeners: DraggableSyntheticListeners;
}

const editorCollisionDetection: CollisionDetection = (args) => {
  const type = args.active.data.current?.type;
  if (type === undefined) return closestCenter(args);
  return closestCenter({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      (container) => container.data.current?.type === type,
    ),
  });
};

const editorKeyboardCoordinates: KeyboardCoordinateGetter = (event, args) => {
  const activeType = args.context.active?.data.current?.type;
  if (activeType !== "section") {
    return sortableKeyboardCoordinates(event, args);
  }
  if (event.code !== "ArrowDown" && event.code !== "ArrowUp") return;
  event.preventDefault();

  const { active, collisionRect, droppableContainers, droppableRects } =
    args.context;
  if (active === null || collisionRect === null) return;
  const movingDown = event.code === "ArrowDown";
  const candidates = droppableContainers
    .getEnabled()
    .filter(
      (container) =>
        container.id !== args.active &&
        container.data.current?.type === "section",
    )
    .filter((container) => {
      const rect = droppableRects.get(container.id);
      if (rect === undefined) return false;
      return movingDown
        ? collisionRect.top < rect.top
        : collisionRect.top > rect.top;
    });
  if (candidates.length === 0) return;

  const collisions = closestCenter({
    active,
    collisionRect,
    droppableRects,
    droppableContainers: candidates,
    pointerCoordinates: null,
  });
  const target = collisions[0]?.id;
  const targetRect =
    target === undefined ? undefined : droppableRects.get(target);
  return targetRect === undefined
    ? undefined
    : { x: targetRect.left, y: targetRect.top };
};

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
  const ingredientRuns = contiguousSectionRuns(draft.ingredients);
  const moveIngredient = (fromKey: string, toKey: string) => {
    const next = moveSectionedRow(draft.ingredients, fromKey, toKey);
    if (next !== null) onDraftChange({ ingredients: next });
  };
  const ingredientSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: editorKeyboardCoordinates,
    }),
  );
  const [activeIngredientKey, setActiveIngredientKey] = React.useState<
    string | null
  >(null);
  const [activeIngredientSectionId, setActiveIngredientSectionId] =
    React.useState<string | null>(null);
  const activeIngredient = draft.ingredients.find(
    (ingredient) => ingredient.key === activeIngredientKey,
  );
  const activeIngredientSection = ingredientRuns.find(
    (run) =>
      run.section !== null &&
      sectionIdForRun(run) === activeIngredientSectionId,
  );
  const handleIngredientDragStart = ({ active }: DragStartEvent) => {
    if (active.data.current?.type === "section") {
      setActiveIngredientSectionId(String(active.id));
      setActiveIngredientKey(null);
    } else {
      setActiveIngredientKey(String(active.id));
      setActiveIngredientSectionId(null);
    }
  };
  const handleIngredientDragEnd = ({ active, over }: DragEndEvent) => {
    if (
      active.data.current?.type === "section" &&
      over !== null &&
      active.id !== over.id
    ) {
      const next = moveSectionRun(
        draft.ingredients,
        String(active.id),
        String(over.id),
      );
      if (next !== null) onDraftChange({ ingredients: next });
    } else if (over !== null && active.id !== over.id) {
      moveIngredient(String(active.id), String(over.id));
    }
    setActiveIngredientKey(null);
    setActiveIngredientSectionId(null);
  };
  const cancelIngredientDrag = () => {
    setActiveIngredientKey(null);
    setActiveIngredientSectionId(null);
  };
  const renderIngredientRow = (ingredient: EditableIngredient) => (
    <SortableIngredientRow
      key={ingredient.key}
      id={`${idPrefix}-ingredient-${ingredient.key}`}
      ingredient={ingredient}
      units={units}
      language={draft.language}
      translationNamespace={namespace}
      onChange={(patch) => onIngredientChange(ingredient.key, patch)}
      onRemove={() => onIngredientRemove(ingredient.key)}
    />
  );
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

      <section id={`${idPrefix}-ingredients`}>
        <h2 className="type-eyebrow">
          {t(`${ingredientNs}.title`, { count: draft.ingredients.length })}
        </h2>
        <div className="hidden md:grid grid-cols-[20px_200px_1fr_184px_132px_34px] gap-2 border-b border-border px-0 pt-2 pb-1.5 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">
          <div />
          <div>{t(`${ingredientNs}.columnAmount`)}</div>
          <div>{t(`${ingredientNs}.food`)}</div>
          <div>{t(`${ingredientNs}.columnPreparation`)}</div>
          <div />
          <div />
        </div>
        <DndContext
          sensors={ingredientSensors}
          collisionDetection={editorCollisionDetection}
          onDragStart={handleIngredientDragStart}
          onDragCancel={cancelIngredientDrag}
          onDragEnd={handleIngredientDragEnd}
        >
          <SortableContext
            items={draft.ingredients.map((ingredient) => ingredient.key)}
            strategy={verticalListSortingStrategy}
          >
            <div>
              {ingredientRuns.map((run) => {
                const rows = run.items.map(renderIngredientRow);
                if (run.section === null) return rows;
                return (
                  <SortableSection
                    key={sectionIdForRun(run)}
                    id={sectionIdForRun(run)}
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
                  >
                    {rows}
                  </SortableSection>
                );
              })}
            </div>
          </SortableContext>
          <DragOverlay>
            {activeIngredientSection !== undefined ? (
              <SectionDragPreview section={activeIngredientSection.section!}>
                {activeIngredientSection.items.map((ingredient) => (
                  <div key={ingredient.key} className="truncate">
                    {ingredient.foodName || ingredient.rawText || "—"}
                  </div>
                ))}
              </SectionDragPreview>
            ) : activeIngredient !== undefined ? (
              <IngredientDragPreview
                ingredient={activeIngredient}
                units={units}
              />
            ) : null}
          </DragOverlay>
        </DndContext>
        <div className="flex flex-wrap gap-2 pt-3">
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
        </div>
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

interface SortableIngredientRowProps {
  id: string;
  ingredient: EditableIngredient;
  units: UnitOption[];
  language: string;
  translationNamespace: EditorNamespace;
  onChange: (patch: Partial<EditableIngredient>) => void;
  onRemove: () => void;
}

function SortableIngredientRow({
  id,
  ingredient,
  units,
  language,
  translationNamespace,
  onChange,
  onRemove,
}: SortableIngredientRowProps) {
  const sortable = useSortable({
    id: ingredient.key,
    data: { type: "row" },
  });
  const sortableProps: IngredientSortableProps = {
    setNodeRef: sortable.setNodeRef,
    setActivatorNodeRef: sortable.setActivatorNodeRef,
    attributes: sortable.attributes,
    listeners: sortable.listeners,
    style: {
      transform: CSS.Transform.toString(sortable.transform),
      transition: sortable.transition,
    },
    isDragging: sortable.isDragging,
  };

  return (
    <IngredientRowEditor
      id={id}
      ingredient={ingredient}
      units={units}
      language={language}
      translationNamespace={translationNamespace}
      onChange={onChange}
      onRemove={onRemove}
      sortable={sortableProps}
    />
  );
}

function SortableSection({
  id,
  namespace,
  kind,
  section,
  onChange,
  onRemove,
  children,
}: {
  id: string;
  namespace: EditorNamespace;
  kind: "ingredients" | "steps";
  section: string;
  onChange: (section: string) => void;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  const draggable = useDraggable({ id, data: { type: "section" } });
  const droppable = useDroppable({ id, data: { type: "section" } });
  const setNodeRef = React.useCallback(
    (node: HTMLElement | null) => {
      draggable.setNodeRef(node);
      droppable.setNodeRef(node);
    },
    [draggable.setNodeRef, droppable.setNodeRef],
  );

  return (
    <div
      ref={setNodeRef}
      data-section-id={id}
      style={{
        transform: CSS.Transform.toString(draggable.transform),
      }}
      className={cn(draggable.isDragging && "opacity-40")}
    >
      <SectionHeadingEditor
        namespace={namespace}
        kind={kind}
        section={section}
        onChange={onChange}
        onRemove={onRemove}
        dragHandle={{
          setActivatorNodeRef: draggable.setActivatorNodeRef,
          attributes: draggable.attributes,
          listeners: draggable.listeners,
        }}
      />
      {children}
    </div>
  );
}

function SectionDragPreview({
  section,
  children,
}: {
  section: string;
  children: React.ReactNode;
}) {
  return (
    <div className="w-[calc(100vw-2rem)] max-w-[640px] rounded-lg border bg-card p-3 shadow-xl">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <GripVertical
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="truncate">{section}</span>
      </div>
      <div className="mt-2 space-y-1 text-sm text-muted-foreground">
        {children}
      </div>
    </div>
  );
}

function IngredientDragPreview({
  ingredient,
  units,
}: {
  ingredient: EditableIngredient;
  units: UnitOption[];
}) {
  const quantity = [ingredient.quantityMin, ingredient.quantityMax]
    .filter((part) => part.trim() !== "")
    .join("–");
  const unit = units.find((candidate) => candidate.code === ingredient.unit);
  const amount = [quantity || "—", unit?.displayName].filter(Boolean).join(" ");

  return (
    <div className="flex w-[calc(100vw-2rem)] max-w-[640px] items-center gap-3 rounded-lg border bg-card px-4 py-2.5 text-sm shadow-xl">
      <GripVertical
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="shrink-0 font-mono font-medium text-muted-foreground">
        {amount}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {ingredient.foodName || "—"}
      </span>
      {ingredient.prepNote !== "" ? (
        <span className="hidden max-w-48 truncate text-muted-foreground sm:block">
          {ingredient.prepNote}
        </span>
      ) : null}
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
  const stepSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: editorKeyboardCoordinates,
    }),
  );
  const runs = contiguousSectionRuns(steps);
  const [activeStepKey, setActiveStepKey] = React.useState<string | null>(null);
  const [activeStepSectionId, setActiveStepSectionId] = React.useState<
    string | null
  >(null);
  const activeStep = steps.find((step) => step.key === activeStepKey);
  const activeStepIndex = steps.findIndex((step) => step.key === activeStepKey);
  const activeStepSection = runs.find(
    (run) =>
      run.section !== null && sectionIdForRun(run) === activeStepSectionId,
  );
  const move = (fromKey: string, toKey: string) => {
    const next = moveSectionedRow(steps, fromKey, toKey);
    if (next !== null) onChange(next);
  };
  const handleStepDragStart = ({ active }: DragStartEvent) => {
    if (active.data.current?.type === "section") {
      setActiveStepSectionId(String(active.id));
      setActiveStepKey(null);
    } else {
      setActiveStepKey(String(active.id));
      setActiveStepSectionId(null);
    }
  };
  const handleStepDragEnd = ({ active, over }: DragEndEvent) => {
    if (
      active.data.current?.type === "section" &&
      over !== null &&
      active.id !== over.id
    ) {
      const next = moveSectionRun(steps, String(active.id), String(over.id));
      if (next !== null) onChange(next);
    } else if (over !== null && active.id !== over.id) {
      move(String(active.id), String(over.id));
    }
    setActiveStepKey(null);
    setActiveStepSectionId(null);
  };
  const cancelStepDrag = () => {
    setActiveStepKey(null);
    setActiveStepSectionId(null);
  };
  const renderStepRow = (
    step: RecipeDocumentDraft["steps"][number],
    index: number,
  ) => (
    <SortableStepRow
      key={step.key}
      step={step}
      index={index}
      namespace={namespace}
      steps={steps}
      onChange={onChange}
    />
  );

  return (
    <section id={id}>
      <h2 className="type-eyebrow">
        {t(`${namespace}:steps.title`, { count: steps.length })}
      </h2>
      <DndContext
        sensors={stepSensors}
        collisionDetection={editorCollisionDetection}
        onDragStart={handleStepDragStart}
        onDragCancel={cancelStepDrag}
        onDragEnd={handleStepDragEnd}
      >
        <SortableContext
          items={steps.map((step) => step.key)}
          strategy={verticalListSortingStrategy}
        >
          <div className="mt-3 flex flex-col gap-3">
            {runs.map((run) => {
              const rows = run.items.map((step, itemIndex) =>
                renderStepRow(step, run.start + itemIndex),
              );
              if (run.section === null) return rows;
              return (
                <SortableSection
                  key={sectionIdForRun(run)}
                  id={sectionIdForRun(run)}
                  namespace={namespace}
                  kind="steps"
                  section={run.section}
                  onChange={(section) =>
                    onChange(
                      updateSectionRange(steps, run.start, run.end, section),
                    )
                  }
                  onRemove={() =>
                    onChange(
                      updateSectionRange(steps, run.start, run.end, null),
                    )
                  }
                >
                  {rows}
                </SortableSection>
              );
            })}
          </div>
        </SortableContext>
        <DragOverlay>
          {activeStepSection !== undefined ? (
            <SectionDragPreview section={activeStepSection.section!}>
              {activeStepSection.items.map((step) => (
                <div key={step.key} className="truncate">
                  {step.text || "—"}
                </div>
              ))}
            </SectionDragPreview>
          ) : activeStep !== undefined ? (
            <StepDragPreview step={activeStep} index={activeStepIndex} />
          ) : null}
        </DragOverlay>
      </DndContext>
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

function SortableStepRow({
  step,
  index,
  namespace,
  steps,
  onChange,
}: {
  step: RecipeDocumentDraft["steps"][number];
  index: number;
  namespace: EditorNamespace;
  steps: RecipeDocumentDraft["steps"];
  onChange: (steps: RecipeDocumentDraft["steps"]) => void;
}) {
  const { t } = useTranslation();
  const sortable = useSortable({
    id: step.key,
    data: { type: "row" },
  });
  return (
    <div
      ref={sortable.setNodeRef}
      style={{
        transform: CSS.Transform.toString(sortable.transform),
        transition: sortable.transition,
      }}
      className={cn(
        "flex items-start gap-2",
        sortable.isDragging && "opacity-40",
      )}
    >
      <button
        ref={sortable.setActivatorNodeRef}
        type="button"
        data-drag-handle
        aria-label={t(`${namespace}:steps.move`)}
        className="mt-2 flex size-8 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing md:size-4"
        {...sortable.attributes}
        {...sortable.listeners}
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </button>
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
          onChange(steps.filter((candidate) => candidate.key !== step.key))
        }
      >
        <Trash2 />
      </Button>
    </div>
  );
}

function StepDragPreview({
  step,
  index,
}: {
  step: RecipeDocumentDraft["steps"][number];
  index: number;
}) {
  return (
    <div className="flex w-[calc(100vw-2rem)] max-w-[640px] items-start gap-2 rounded-xl border bg-card p-3 shadow-xl">
      <GripVertical
        aria-hidden="true"
        className="mt-2 size-4 shrink-0 text-muted-foreground"
      />
      <span className="mt-1.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-xs text-muted-foreground">
        {index + 1}
      </span>
      <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm">
        {step.text || "—"}
      </p>
    </div>
  );
}

function SectionHeadingEditor({
  namespace,
  kind,
  section,
  onChange,
  onRemove,
  dragHandle,
}: {
  namespace: EditorNamespace;
  kind: "ingredients" | "steps";
  section: string;
  onChange: (section: string) => void;
  onRemove: () => void;
  dragHandle: SectionDragHandleProps;
}) {
  const { t } = useTranslation();
  const headingNs = `${namespace}:${kind}`;
  return (
    <div className="flex items-center gap-2 border-t px-4 pt-3">
      <button
        ref={dragHandle.setActivatorNodeRef}
        type="button"
        data-drag-handle
        aria-label={t(`${headingNs}.move`)}
        className="flex size-8 shrink-0 cursor-grab touch-none items-center justify-center text-muted-foreground active:cursor-grabbing md:size-4"
        {...dragHandle.attributes}
        {...dragHandle.listeners}
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </button>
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
        <X />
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

function sectionIdForRun<T extends { key: string }>(run: {
  items: T[];
}): string {
  return `section:${run.items[0]!.key}`;
}

function moveSectionRun<T extends { key: string; section: string | null }>(
  items: T[],
  fromId: string,
  toId: string,
): T[] | null {
  const runs = contiguousSectionRuns(items);
  const from = runs.findIndex(
    (run) => run.section !== null && sectionIdForRun(run) === fromId,
  );
  const to = runs.findIndex(
    (run) => run.section !== null && sectionIdForRun(run) === toId,
  );
  if (from < 0 || to < 0 || from === to) return null;
  const nextRuns = [...runs];
  const [moved] = nextRuns.splice(from, 1);
  if (moved === undefined) return null;
  const insertionIndex = from < to ? to - 1 : to;
  nextRuns.splice(insertionIndex, 0, moved);
  return nextRuns.flatMap((run) => run.items);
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
      <h2 className="type-eyebrow">{t(`${namespace}:tags.title`)}</h2>
      <div className="mt-3 flex flex-wrap gap-2">
        {tags.map((tag) => (
          <Badge key={tag} variant="outline" className="gap-1 pr-1">
            {tag}
            {/* Every tag here is already attached — there's no separate
                "accept" action to wire up, so this is a status glyph, not a
                button. Reject (below) is the one real action. */}
            <Check aria-hidden="true" className="size-3 text-(--success)" />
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
              <X />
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
