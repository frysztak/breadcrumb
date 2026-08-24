import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { inferOutput } from "@trpc/tanstack-react-query";
import {
  AlertCircle,
  Check,
  Copy,
  LoaderCircle,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { api, trpcClient } from "@/trpc/client";
import { formatDateTime } from "@/i18n/format";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { toast } from "@/shared/components/ui/toast";
import { Skeleton } from "@/shared/components/ui/skeleton";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@/shared/components/ui/alert";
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
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/shared/components/ui/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/shared/components/ui/field";
import { Input } from "@/shared/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/components/ui/table";

export type UserToken = inferOutput<typeof api.tokens.list>["items"][number];
type CreatedToken = Pick<
  inferOutput<typeof api.tokens.create>,
  "name" | "token"
>;

type CopyStatus = "idle" | "copied" | "error";

export function ApiTokenSettings() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const tokensQuery = useQuery(api.tokens.list.queryOptions());
  const revokeToken = useMutation(api.tokens.revoke.mutationOptions());
  const [name, setName] = React.useState("");
  const [nameError, setNameError] = React.useState(false);
  const [createError, setCreateError] = React.useState(false);
  const [isCreating, setIsCreating] = React.useState(false);
  const [createdToken, setCreatedToken] = React.useState<CreatedToken | null>(
    null,
  );
  const [copyStatus, setCopyStatus] = React.useState<CopyStatus>("idle");
  const [revokeCandidate, setRevokeCandidate] =
    React.useState<UserToken | null>(null);

  const submitCreate = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (trimmedName.length === 0) {
      setNameError(true);
      return;
    }

    setNameError(false);
    setCreateError(false);
    setIsCreating(true);
    let result: CreatedToken;
    try {
      // Use the typed client directly so the plaintext never enters the
      // TanStack Query mutation cache.
      result = await trpcClient.tokens.create.mutate({ name: trimmedName });
    } catch {
      // The error is rendered below without logging the token or request
      // payload.
      setCreateError(true);
      return;
    } finally {
      setIsCreating(false);
    }

    // The plaintext is kept only in component-local state for this reveal.
    setName("");
    setCopyStatus("idle");
    setCreatedToken({ name: result.name, token: result.token });

    try {
      await queryClient.invalidateQueries(api.tokens.pathFilter());
    } catch {
      // The list query owns its error state; the newly-created secret is still
      // available because creation itself succeeded.
    }
  };

  const requestRevoke = (token: UserToken) => {
    revokeToken.reset();
    setRevokeCandidate(token);
  };

  const closeSecret = () => {
    setCreatedToken(null);
    setCopyStatus("idle");
  };

  const copySecret = async () => {
    if (createdToken === null) return;

    try {
      await navigator.clipboard.writeText(createdToken.token);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("error");
    }
  };

  const confirmRevoke = async () => {
    if (revokeCandidate === null || revokeToken.isPending) return;

    try {
      await revokeToken.mutateAsync({ id: revokeCandidate.id });
    } catch {
      return;
    }

    setRevokeCandidate(null);
    revokeToken.reset();
    try {
      await queryClient.invalidateQueries(api.tokens.pathFilter());
    } catch {
      // The list query owns its error state; the revoke itself succeeded.
    }
    toast.add({ type: "success", title: t("settings:tokens.revoked") });
  };

  const tokens = tokensQuery.data?.items ?? [];

  return (
    <>
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <CardTitle>{t("settings:tokens.title")}</CardTitle>
              <CardDescription>
                {t("settings:tokens.description")}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <form className="flex flex-col gap-4" onSubmit={submitCreate}>
            <FieldGroup>
              <Field data-invalid={nameError}>
                <FieldLabel htmlFor="settings-token-name">
                  {t("settings:tokens.nameLabel")}
                </FieldLabel>
                <Input
                  id="settings-token-name"
                  type="text"
                  autoComplete="off"
                  maxLength={100}
                  required
                  value={name}
                  aria-invalid={nameError}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (nameError) setNameError(false);
                    if (createError) setCreateError(false);
                  }}
                  placeholder={t("settings:tokens.namePlaceholder")}
                />
                {nameError ? (
                  <FieldError>{t("settings:tokens.nameRequired")}</FieldError>
                ) : (
                  <FieldDescription>
                    {t("settings:tokens.nameHint")}
                  </FieldDescription>
                )}
              </Field>
            </FieldGroup>
            {createError ? (
              <Alert variant="destructive">
                <AlertCircle data-icon="inline-start" />
                <AlertTitle>{t("settings:tokens.createError")}</AlertTitle>
              </Alert>
            ) : null}
            <Button
              type="submit"
              className="w-full sm:w-fit"
              disabled={isCreating}
            >
              {isCreating ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : null}
              {isCreating
                ? t("settings:tokens.creating")
                : t("settings:tokens.create")}
            </Button>
          </form>

          <div className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">
              {t("settings:tokens.listTitle")}
            </h3>
            {tokensQuery.isError ? (
              <QueryErrorState onRetry={() => tokensQuery.refetch()} />
            ) : tokensQuery.isPending ? (
              <TokenListSkeleton label={t("settings:tokens.loading")} />
            ) : (
              <TokenList tokens={tokens} onRevoke={requestRevoke} />
            )}
          </div>
        </CardContent>
      </Card>

      <TokenSecretDialog
        token={createdToken}
        copyStatus={copyStatus}
        onCopy={() => void copySecret()}
        onOpenChange={(open) => {
          if (!open) closeSecret();
        }}
        onDone={closeSecret}
      />

      <AlertDialog
        open={revokeCandidate !== null}
        onOpenChange={(open) => {
          if (!open && !revokeToken.isPending) {
            setRevokeCandidate(null);
            revokeToken.reset();
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("settings:tokens.revokeTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {revokeCandidate === null
                ? null
                : t("settings:tokens.revokeDescription", {
                    name: revokeCandidate.name,
                  })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {revokeToken.error ? (
            <p role="alert" className="text-sm text-destructive">
              {t("settings:tokens.revokeError")}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revokeToken.isPending}>
              {t("settings:tokens.cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={revokeToken.isPending}
              onClick={() => void confirmRevoke()}
            >
              {revokeToken.isPending ? (
                <LoaderCircle
                  data-icon="inline-start"
                  className="animate-spin"
                />
              ) : (
                <Trash2 data-icon="inline-start" />
              )}
              {revokeToken.isPending
                ? t("settings:tokens.revoking")
                : t("settings:tokens.confirmRevoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function TokenList({
  tokens,
  onRevoke,
}: {
  tokens: UserToken[];
  onRevoke: (token: UserToken) => void;
}) {
  const { t } = useTranslation();

  if (tokens.length === 0) {
    return (
      <Empty className="min-h-40 border border-dashed bg-card">
        <EmptyHeader>
          <EmptyTitle>{t("settings:tokens.emptyTitle")}</EmptyTitle>
          <EmptyDescription>
            {t("settings:tokens.emptyDescription")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-border md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>{t("settings:tokens.nameLabel")}</TableHead>
              <TableHead>{t("settings:tokens.scope")}</TableHead>
              <TableHead>{t("settings:tokens.created")}</TableHead>
              <TableHead>{t("settings:tokens.lastUsed")}</TableHead>
              <TableHead className="w-28">
                <span className="sr-only">{t("settings:tokens.actions")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.map((token) => (
              <TokenRow key={token.id} token={token} onRevoke={onRevoke} />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {tokens.map((token) => (
          <TokenCard key={token.id} token={token} onRevoke={onRevoke} />
        ))}
      </div>
    </>
  );
}

function TokenRow({
  token,
  onRevoke,
}: {
  token: UserToken;
  onRevoke: (token: UserToken) => void;
}) {
  const { t } = useTranslation();
  return (
    <TableRow>
      <TableCell className="font-medium">{token.name}</TableCell>
      <TableCell>
        <ScopeBadge scope={token.scope} />
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        {formatDateTime(token.createdAt, { dateStyle: "medium" })}
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        <LastUsed value={token.lastUsedAt} />
      </TableCell>
      <TableCell>
        <RevokeButton
          name={token.name}
          label={t("settings:tokens.revoke")}
          onClick={() => onRevoke(token)}
        />
      </TableCell>
    </TableRow>
  );
}

function TokenCard({
  token,
  onRevoke,
}: {
  token: UserToken;
  onRevoke: (token: UserToken) => void;
}) {
  const { t } = useTranslation();
  return (
    <article className="flex items-start gap-3 rounded-xl border border-border bg-card p-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{token.name}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <ScopeBadge scope={token.scope} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          {t("settings:tokens.createdOn", {
            date: formatDateTime(token.createdAt, { dateStyle: "medium" }),
          })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("settings:tokens.lastUsedOn", {
            date: formatLastUsed(
              token.lastUsedAt,
              t("settings:tokens.neverUsed"),
            ),
          })}
        </p>
      </div>
      <RevokeButton
        name={token.name}
        label={t("settings:tokens.revoke")}
        onClick={() => onRevoke(token)}
      />
    </article>
  );
}

function ScopeBadge({ scope }: { scope: UserToken["scope"] }) {
  const { t } = useTranslation();
  return (
    <Badge variant="secondary">
      {scope === "capture" ? t("settings:tokens.scopes.capture") : scope}
    </Badge>
  );
}

function LastUsed({ value }: { value: UserToken["lastUsedAt"] }) {
  const { t } = useTranslation();
  return formatLastUsed(value, t("settings:tokens.neverUsed"));
}

function formatLastUsed(
  value: UserToken["lastUsedAt"],
  neverUsedLabel: string,
): string {
  return value === null
    ? neverUsedLabel
    : formatDateTime(value, { dateStyle: "medium", timeStyle: "short" });
}

function RevokeButton({
  name,
  label,
  onClick,
}: {
  name: string;
  label: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      aria-label={`${label}: ${name}`}
      onClick={onClick}
    >
      <Trash2 data-icon="inline-start" />
      {label}
    </Button>
  );
}

function TokenListSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
    >
      {Array.from({ length: 3 }, (_, index) => (
        <div
          key={index}
          className="flex items-center gap-4 border-b border-border py-3 last:border-0"
        >
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-5 w-20" />
          <Skeleton className="ml-auto h-4 w-24" />
        </div>
      ))}
    </div>
  );
}

function TokenSecretDialog({
  token,
  copyStatus,
  onCopy,
  onOpenChange,
  onDone,
}: {
  token: CreatedToken | null;
  copyStatus: CopyStatus;
  onCopy: () => void;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={token !== null} onOpenChange={onOpenChange}>
      <DialogContent
        closeLabel={t("settings:tokens.close")}
        className="sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>{t("settings:tokens.secretTitle")}</DialogTitle>
          <DialogDescription>
            {token === null
              ? null
              : t("settings:tokens.secretDescription", { name: token.name })}
          </DialogDescription>
        </DialogHeader>
        <Alert>
          <ShieldAlert data-icon="inline-start" />
          <AlertTitle>{t("settings:tokens.secretWarningTitle")}</AlertTitle>
          <AlertDescription>
            {t("settings:tokens.secretWarning")}
          </AlertDescription>
        </Alert>
        <div className="flex items-start gap-2">
          <code className="min-w-0 flex-1 overflow-x-auto rounded-md border border-border bg-muted px-3 py-2 font-mono text-sm break-all select-all">
            {token?.token}
          </code>
          <Button type="button" variant="outline" onClick={onCopy}>
            {copyStatus === "copied" ? (
              <Check data-icon="inline-start" />
            ) : (
              <Copy data-icon="inline-start" />
            )}
            {t("settings:tokens.copy")}
          </Button>
        </div>
        {copyStatus === "copied" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings:tokens.copied")}
          </p>
        ) : null}
        {copyStatus === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            {t("settings:tokens.copyFailed")}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" onClick={onDone}>
            {t("settings:tokens.done")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
