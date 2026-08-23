import * as React from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, LoaderCircle } from "lucide-react";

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
import { Button } from "@/shared/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/shared/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";

import type { AdminToken, AdminUser } from "./admin-utils";

export interface NewUserValues {
  email: string;
  displayName: string;
  password: string;
  role: "admin" | "user";
}

export interface EditUserValues {
  displayName: string;
  role: "admin" | "user";
  uiLanguage: string;
  unitPref: "metric" | "imperial";
}

export function AddUserDialog({
  open,
  isPending,
  error,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  isPending: boolean;
  error: "conflict" | "generic" | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: NewUserValues) => void;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = React.useState("");
  const [displayName, setDisplayName] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [role, setRole] = React.useState<NewUserValues["role"]>("user");

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit({
      email: email.trim(),
      displayName: displayName.trim(),
      password,
      role,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("admin:close")}>
        <DialogHeader>
          <DialogTitle>{t("admin:users.dialogs.add.title")}</DialogTitle>
          <DialogDescription>
            {t("admin:users.dialogs.add.description")}
          </DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-5" onSubmit={submit}>
          <FieldGroup>
            <Field data-invalid={error === "conflict"}>
              <FieldLabel htmlFor="admin-add-email">
                {t("admin:users.fields.email")}
              </FieldLabel>
              <Input
                id="admin-add-email"
                type="email"
                autoComplete="off"
                required
                value={email}
                aria-invalid={error === "conflict"}
                onChange={(event) => setEmail(event.target.value)}
              />
              {error === "conflict" ? (
                <FieldError>
                  {t("admin:users.errors.duplicateEmail")}
                </FieldError>
              ) : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="admin-add-display-name">
                {t("admin:users.fields.displayName")}
              </FieldLabel>
              <Input
                id="admin-add-display-name"
                required
                maxLength={100}
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="admin-add-password">
                {t("admin:users.fields.password")}
              </FieldLabel>
              <Input
                id="admin-add-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={10}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <FieldDescription>
                {t("admin:users.fields.passwordHint")}
              </FieldDescription>
            </Field>
            <RolePicker value={role} onChange={setRole} />
          </FieldGroup>
          {error === "generic" ? <FormError /> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("admin:cancel")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {isPending
                ? t("admin:users.dialogs.saving")
                : t("admin:users.dialogs.add.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function EditUserDialog({
  user,
  open,
  isPending,
  error,
  onOpenChange,
  onSubmit,
}: {
  user: AdminUser | null;
  open: boolean;
  isPending: boolean;
  error: "generic" | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (values: EditUserValues) => void;
}) {
  const { t } = useTranslation();
  const [displayName, setDisplayName] = React.useState(
    () => user?.displayName ?? "",
  );
  const [role, setRole] = React.useState<EditUserValues["role"]>(
    () => user?.role ?? "user",
  );
  const [uiLanguage, setUiLanguage] = React.useState(
    () => user?.uiLanguage ?? "en",
  );
  const [unitPref, setUnitPref] = React.useState<EditUserValues["unitPref"]>(
    () => user?.unitPref ?? "metric",
  );

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit({ displayName: displayName.trim(), role, uiLanguage, unitPref });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("admin:close")}>
        <DialogHeader>
          <DialogTitle>{t("admin:users.dialogs.edit.title")}</DialogTitle>
          <DialogDescription>
            {t("admin:users.dialogs.edit.description")}
          </DialogDescription>
        </DialogHeader>
        {user !== null ? (
          <form className="flex flex-col gap-5" onSubmit={submit}>
            <div className="rounded-lg border border-border bg-muted/40 px-3 py-2">
              <p className="text-sm font-medium">{user.displayName}</p>
              <p className="text-xs text-muted-foreground">{user.email}</p>
            </div>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="admin-edit-display-name">
                  {t("admin:users.fields.displayName")}
                </FieldLabel>
                <Input
                  id="admin-edit-display-name"
                  required
                  maxLength={100}
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </Field>
              <RolePicker value={role} onChange={setRole} />
              <Field>
                <FieldLabel htmlFor="admin-edit-language">
                  {t("admin:users.fields.language")}
                </FieldLabel>
                <Select
                  value={uiLanguage}
                  onValueChange={(value) =>
                    value !== null && setUiLanguage(value)
                  }
                >
                  <SelectTrigger id="admin-edit-language" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="en">
                        {t("admin:users.languages.en")}
                      </SelectItem>
                      <SelectItem value="pl">
                        {t("admin:users.languages.pl")}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="admin-edit-units">
                  {t("admin:users.fields.units")}
                </FieldLabel>
                <Select
                  value={unitPref}
                  onValueChange={(value) =>
                    value !== null &&
                    setUnitPref(value as EditUserValues["unitPref"])
                  }
                >
                  <SelectTrigger id="admin-edit-units" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="metric">
                        {t("admin:users.units.metric")}
                      </SelectItem>
                      <SelectItem value="imperial">
                        {t("admin:users.units.imperial")}
                      </SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            </FieldGroup>
            {role === "user" && user.role === "admin" ? (
              <Alert>
                <AlertTriangle />
                <AlertDescription>
                  {t("admin:users.dialogs.edit.demoteHint")}
                </AlertDescription>
              </Alert>
            ) : null}
            {error === "generic" ? <FormError /> : null}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={() => onOpenChange(false)}
              >
                {t("admin:cancel")}
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? (
                  <LoaderCircle
                    data-icon="inline-start"
                    className="animate-spin"
                  />
                ) : null}
                {isPending
                  ? t("admin:users.dialogs.saving")
                  : t("admin:users.dialogs.edit.submit")}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

export function ResetPasswordDialog({
  user,
  open,
  isPending,
  error,
  onOpenChange,
  onSubmit,
}: {
  user: AdminUser | null;
  open: boolean;
  isPending: boolean;
  error: "generic" | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (password: string) => void;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = React.useState("");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent closeLabel={t("admin:close")}>
        <DialogHeader>
          <DialogTitle>{t("admin:users.dialogs.reset.title")}</DialogTitle>
          <DialogDescription>
            {user === null
              ? null
              : t("admin:users.dialogs.reset.description", {
                  name: user.displayName,
                })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit(password);
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="admin-reset-password">
                {t("admin:users.fields.newPassword")}
              </FieldLabel>
              <Input
                id="admin-reset-password"
                type="password"
                autoComplete="new-password"
                minLength={10}
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <FieldDescription>
                {t("admin:users.fields.passwordHint")}
              </FieldDescription>
            </Field>
          </FieldGroup>
          <Alert>
            <AlertTriangle />
            <AlertDescription>
              {t("admin:users.dialogs.reset.warning")}
            </AlertDescription>
          </Alert>
          {error === "generic" ? <FormError /> : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={() => onOpenChange(false)}
            >
              {t("admin:cancel")}
            </Button>
            <Button type="submit" disabled={isPending}>
              {isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {isPending
                ? t("admin:users.dialogs.saving")
                : t("admin:users.dialogs.reset.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DisableUserDialog({
  user,
  mode,
  open,
  isPending,
  onOpenChange,
  onConfirm,
}: {
  user: AdminUser | null;
  mode: "disable" | "enable";
  open: boolean;
  isPending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const disabling = mode === "disable";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              disabling
                ? "admin:users.confirm.disableTitle"
                : "admin:users.confirm.enableTitle",
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {user === null
              ? null
              : t(
                  disabling
                    ? "admin:users.confirm.disableDescription"
                    : "admin:users.confirm.enableDescription",
                  { name: user.displayName },
                )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {t("admin:users.confirm.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant={disabling ? "destructive" : "default"}
            disabled={isPending}
            onClick={onConfirm}
          >
            {isPending ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            {t(
              disabling
                ? "admin:users.confirm.disable"
                : "admin:users.confirm.enable",
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RolePicker({
  value,
  onChange,
}: {
  value: "admin" | "user";
  onChange: (value: "admin" | "user") => void;
}) {
  const { t } = useTranslation();
  return (
    <FieldSet>
      <FieldLegend variant="label">{t("admin:users.fields.role")}</FieldLegend>
      <RadioGroup
        value={value}
        onValueChange={(next) => {
          if (next === "admin" || next === "user") onChange(next);
        }}
      >
        <label className="flex items-start gap-2 rounded-lg border border-border p-2.5 has-data-checked:border-primary has-data-checked:bg-primary/5">
          <RadioGroupItem
            value="user"
            aria-label={t("admin:users.roles.user")}
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {t("admin:users.roles.user")}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("admin:users.roleDescriptions.user")}
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 rounded-lg border border-border p-2.5 has-data-checked:border-primary has-data-checked:bg-primary/5">
          <RadioGroupItem
            value="admin"
            aria-label={t("admin:users.roles.admin")}
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">
              {t("admin:users.roles.admin")}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("admin:users.roleDescriptions.admin")}
            </span>
          </span>
        </label>
      </RadioGroup>
    </FieldSet>
  );
}

export function RevokeKeyDialog({
  token,
  open,
  isPending,
  onOpenChange,
  onConfirm,
}: {
  token: AdminToken | null;
  open: boolean;
  isPending: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("admin:keys.confirm.title")}</AlertDialogTitle>
          <AlertDialogDescription>
            {token === null
              ? null
              : t("admin:keys.confirm.description", {
                  name: token.name,
                  owner: token.owner.displayName,
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>
            {t("admin:keys.confirm.keep")}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isPending}
            onClick={onConfirm}
          >
            {isPending ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            {t("admin:keys.confirm.revoke")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function FormError() {
  const { t } = useTranslation();
  return (
    <p role="alert" className="text-sm text-destructive">
      {t("admin:errors.generic")}
    </p>
  );
}
