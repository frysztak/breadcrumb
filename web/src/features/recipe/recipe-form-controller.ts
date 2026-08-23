import * as React from "react";
import {
  useForm,
  type DefaultValues,
  type UseFormReturn,
} from "react-hook-form";

import type { RecipeDocumentDraft } from "./document-editor";
import { toast } from "@/shared/components/ui/toast";

export interface RecipeFormSaveResult<TDraft, TResult> {
  draft: TDraft;
  result: TResult;
  stale: boolean;
}

export interface RecipeFormSaveState<TError extends string> {
  validationError: TError | null;
}

export function useRecipeFormController<
  TDraft extends RecipeDocumentDraft,
  TResult,
  TError extends string,
>({
  defaultValues,
  validate,
  save,
  onSaved,
  successTitle,
  failureTitle,
  defaultIntent,
}: {
  defaultValues: DefaultValues<TDraft>;
  validate: (draft: TDraft) => TError | null;
  save: (
    draft: TDraft,
    intent: string,
  ) => Promise<RecipeFormSaveResult<TDraft, TResult>>;
  onSaved?: (
    saved: RecipeFormSaveResult<TDraft, TResult>,
    intent: string,
  ) => void;
  successTitle: (intent: string) => string;
  failureTitle: string;
  defaultIntent: string;
}): {
  form: UseFormReturn<TDraft>;
  isDirty: boolean;
  staleNotice: boolean;
  saveState: RecipeFormSaveState<TError>;
  saveAction: (formData: FormData) => void;
} {
  const form = useForm<TDraft>({ defaultValues });
  const {
    formState: { isDirty },
  } = form;
  const [staleNotice, setStaleNotice] = React.useState(false);
  const [saveState, saveAction] = React.useActionState(
    async (
      _previous: RecipeFormSaveState<TError>,
      formData: FormData,
    ): Promise<RecipeFormSaveState<TError>> => {
      const draft = form.getValues();
      const validationError = validate(draft);
      if (validationError !== null) return { validationError };

      const intent =
        typeof formData.get("intent") === "string"
          ? String(formData.get("intent"))
          : defaultIntent;
      try {
        const saved = await save(draft, intent);
        form.reset(saved.draft);
        setStaleNotice(saved.stale);
        toast.add({
          type: "success",
          title: successTitle(intent),
        });
        onSaved?.(saved, intent);
      } catch {
        toast.add({ type: "error", title: failureTitle });
      }
      return { validationError: null };
    },
    { validationError: null },
  );

  return { form, isDirty, staleNotice, saveState, saveAction };
}
