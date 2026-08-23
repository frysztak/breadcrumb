import { useTranslation } from "react-i18next";
import { KeyRound, MoreHorizontal } from "lucide-react";

import { formatDateTime } from "@/i18n/format";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/components/ui/table";

import type { AdminToken } from "./admin-utils";

export function KeysList({
  tokens,
  compact = false,
  filtered = false,
  onRevoke,
}: {
  tokens: AdminToken[];
  compact?: boolean;
  filtered?: boolean;
  onRevoke: (token: AdminToken) => void;
}) {
  const { t } = useTranslation();
  if (tokens.length === 0) {
    return (
      <Empty
        className={
          compact ? "min-h-32" : "min-h-64 border border-dashed bg-card"
        }
      >
        <EmptyMedia variant="icon">
          <KeyRound />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>
            {t(filtered ? "admin:keys.noMatches" : "admin:keys.noTokens")}
          </EmptyTitle>
          <EmptyDescription>
            {t(
              filtered ? "admin:keys.noMatchesHint" : "admin:keys.noTokensHint",
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (compact) {
    return (
      <div className="flex flex-col gap-2">
        {tokens.map((token) => (
          <KeyCard key={token.id} token={token} compact onRevoke={onRevoke} />
        ))}
      </div>
    );
  }

  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>{t("admin:keys.columns.name")}</TableHead>
              <TableHead>{t("admin:keys.columns.owner")}</TableHead>
              <TableHead>{t("admin:keys.columns.created")}</TableHead>
              <TableHead>{t("admin:keys.columns.lastUsed")}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">
                  {t("admin:keys.columns.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tokens.map((token) => (
              <KeyRow key={token.id} token={token} onRevoke={onRevoke} />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {tokens.map((token) => (
          <KeyCard key={token.id} token={token} onRevoke={onRevoke} />
        ))}
      </div>
    </>
  );
}

function KeyRow({
  token,
  onRevoke,
}: {
  token: AdminToken;
  onRevoke: (token: AdminToken) => void;
}) {
  const { t } = useTranslation();
  return (
    <TableRow
      className={
        token.owner.disabledAt !== null ? "opacity-60 grayscale" : undefined
      }
    >
      <TableCell>
        <div className="flex items-center gap-2 font-medium">
          <KeyRound className="size-4 text-muted-foreground" />
          {token.name}
        </div>
      </TableCell>
      <TableCell>
        <div className="flex flex-col">
          <span className="font-medium">{token.owner.displayName}</span>
          <span className="text-xs text-muted-foreground">
            {token.owner.email}
          </span>
          {token.owner.disabledAt !== null ? (
            <Badge variant="warning" className="mt-1 self-start">
              {t("admin:keys.disabledOwner")}
            </Badge>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
        {formatDateTime(token.createdAt, { dateStyle: "medium" })}
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
        <LastUsed token={token} />
      </TableCell>
      <TableCell>
        <KeyActions token={token} onRevoke={onRevoke} />
      </TableCell>
    </TableRow>
  );
}

function KeyCard({
  token,
  compact = false,
  onRevoke,
}: {
  token: AdminToken;
  compact?: boolean;
  onRevoke: (token: AdminToken) => void;
}) {
  const { t } = useTranslation();
  return (
    <article
      className={`flex items-start gap-3 rounded-xl border border-border bg-card p-3 ${token.owner.disabledAt !== null ? "opacity-60 grayscale" : ""}`}
    >
      <KeyRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{token.name}</p>
        {!compact ? (
          <p className="truncate text-sm text-muted-foreground">
            {token.owner.displayName}{" "}
            <span aria-hidden="true">{String.fromCharCode(183)}</span>{" "}
            {token.owner.email}
          </p>
        ) : null}
        {token.owner.disabledAt !== null ? (
          <Badge variant="warning" className="mt-1">
            {t("admin:keys.disabledOwner")}
          </Badge>
        ) : null}
        <p className="mt-2 text-xs text-muted-foreground">
          {t("admin:keys.createdOn", {
            date: formatDateTime(token.createdAt, { dateStyle: "medium" }),
          })}
        </p>
        <p className="text-xs text-muted-foreground">
          {t("admin:keys.lastUsedLabel")}: <LastUsed token={token} />
        </p>
      </div>
      <KeyActions token={token} onRevoke={onRevoke} />
    </article>
  );
}

function LastUsed({ token }: { token: AdminToken }) {
  const { t } = useTranslation();
  return token.lastUsedAt === null
    ? t("admin:keys.neverUsed")
    : formatDateTime(token.lastUsedAt, {
        dateStyle: "medium",
        timeStyle: "short",
      });
}

function KeyActions({
  token,
  onRevoke,
}: {
  token: AdminToken;
  onRevoke: (token: AdminToken) => void;
}) {
  const { t } = useTranslation();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("admin:keys.rowMenu", { name: token.name })}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem variant="destructive" onClick={() => onRevoke(token)}>
          {t("admin:keys.revoke")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
