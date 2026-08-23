import { useTranslation } from "react-i18next";
import { MoreHorizontal, UserRound } from "lucide-react";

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

import type { AdminUser } from "./admin-utils";

export function UsersTable({
  users,
  currentUserId,
  onOpen,
  onEdit,
  onResetPassword,
  onDisable,
  onEnable,
  filtered,
}: {
  users: AdminUser[];
  currentUserId: string | null;
  onOpen: (user: AdminUser) => void;
  onEdit: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
  onDisable: (user: AdminUser) => void;
  onEnable: (user: AdminUser) => void;
  filtered: boolean;
}) {
  const { t } = useTranslation();

  if (users.length === 0) {
    return (
      <Empty className="min-h-72 border border-dashed bg-card">
        <EmptyMedia
          variant="default"
          className="size-13 rounded-full border border-border bg-muted text-primary"
        >
          <UserRound />
        </EmptyMedia>
        <EmptyHeader>
          <EmptyTitle className="font-display text-xl font-medium">
            {filtered
              ? t("admin:users.noMatches")
              : t("admin:users.emptyTitle")}
          </EmptyTitle>
          <EmptyDescription className="max-w-[48ch]">
            {filtered ? t("admin:users.noMatchesHint") : t("admin:users.empty")}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <>
      <div className="hidden overflow-hidden rounded-xl border border-border bg-card md:block">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              <TableHead>{t("admin:users.columns.user")}</TableHead>
              <TableHead>{t("admin:users.columns.role")}</TableHead>
              <TableHead>{t("admin:users.columns.preferences")}</TableHead>
              <TableHead>{t("admin:users.columns.status")}</TableHead>
              <TableHead>{t("admin:users.columns.created")}</TableHead>
              <TableHead className="w-12">
                <span className="sr-only">
                  {t("admin:users.columns.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((user) => (
              <UserRow
                key={user.id}
                user={user}
                own={user.id === currentUserId}
                onOpen={onOpen}
                onEdit={onEdit}
                onResetPassword={onResetPassword}
                onDisable={onDisable}
                onEnable={onEnable}
              />
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="flex flex-col gap-2 md:hidden">
        {users.map((user) => (
          <UserCard
            key={user.id}
            user={user}
            own={user.id === currentUserId}
            onOpen={onOpen}
            onEdit={onEdit}
            onResetPassword={onResetPassword}
            onDisable={onDisable}
            onEnable={onEnable}
          />
        ))}
      </div>
    </>
  );
}

function UserRow({
  user,
  own,
  onOpen,
  onEdit,
  onResetPassword,
  onDisable,
  onEnable,
}: {
  user: AdminUser;
  own: boolean;
  onOpen: (user: AdminUser) => void;
  onEdit: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
  onDisable: (user: AdminUser) => void;
  onEnable: (user: AdminUser) => void;
}) {
  const { t } = useTranslation();
  return (
    <TableRow
      className={user.disabledAt !== null ? "opacity-60 grayscale" : undefined}
    >
      <TableCell>
        <button
          type="button"
          className="flex min-w-0 flex-col items-start text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          onClick={() => onOpen(user)}
        >
          <span className="flex items-center gap-2 font-medium text-foreground">
            {user.displayName}
            {own ? (
              <Badge variant="outline">{t("admin:users.you")}</Badge>
            ) : null}
          </span>
          <span className="truncate text-sm text-muted-foreground">
            {user.email}
          </span>
        </button>
      </TableCell>
      <TableCell>
        <Badge variant={user.role === "admin" ? "primary" : "secondary"}>
          {t(`admin:users.roles.${user.role}`)}
        </Badge>
      </TableCell>
      <TableCell className="text-xs text-muted-foreground">
        <span className="block">
          {t(`admin:users.languages.${user.uiLanguage}`)}
        </span>
        <span className="block">{t(`admin:users.units.${user.unitPref}`)}</span>
      </TableCell>
      <TableCell>
        <UserStatus user={user} />
      </TableCell>
      <TableCell className="whitespace-nowrap text-xs text-muted-foreground">
        {formatDateTime(user.createdAt, { dateStyle: "medium" })}
      </TableCell>
      <TableCell>
        <UserActions
          user={user}
          own={own}
          onOpen={onOpen}
          onEdit={onEdit}
          onResetPassword={onResetPassword}
          onDisable={onDisable}
          onEnable={onEnable}
        />
      </TableCell>
    </TableRow>
  );
}

function UserCard({
  user,
  own,
  onOpen,
  onEdit,
  onResetPassword,
  onDisable,
  onEnable,
}: {
  user: AdminUser;
  own: boolean;
  onOpen: (user: AdminUser) => void;
  onEdit: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
  onDisable: (user: AdminUser) => void;
  onEnable: (user: AdminUser) => void;
}) {
  const { t } = useTranslation();
  return (
    <article
      className={`flex items-start gap-3 rounded-xl border border-border bg-card p-3 ${user.disabledAt !== null ? "opacity-60 grayscale" : ""}`}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 flex-col items-start text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={() => onOpen(user)}
      >
        <span className="flex max-w-full items-center gap-2 truncate font-medium">
          <span className="truncate">{user.displayName}</span>
          {own ? <Badge variant="outline">{t("admin:users.you")}</Badge> : null}
        </span>
        <span className="max-w-full truncate text-sm text-muted-foreground">
          {user.email}
        </span>
        <span className="mt-2 flex flex-wrap items-center gap-2">
          <Badge variant={user.role === "admin" ? "primary" : "secondary"}>
            {t(`admin:users.roles.${user.role}`)}
          </Badge>
          <UserStatus user={user} />
        </span>
      </button>
      <UserActions
        user={user}
        own={own}
        onOpen={onOpen}
        onEdit={onEdit}
        onResetPassword={onResetPassword}
        onDisable={onDisable}
        onEnable={onEnable}
      />
    </article>
  );
}

function UserStatus({ user }: { user: AdminUser }) {
  const { t } = useTranslation();
  if (user.disabledAt === null) {
    return <Badge variant="success">{t("admin:users.status.active")}</Badge>;
  }
  return (
    <Badge variant="warning">
      {t("admin:users.status.disabled", {
        date: formatDateTime(user.disabledAt, { dateStyle: "medium" }),
      })}
    </Badge>
  );
}

function UserActions({
  user,
  own,
  onOpen,
  onEdit,
  onResetPassword,
  onDisable,
  onEnable,
}: {
  user: AdminUser;
  own: boolean;
  onOpen: (user: AdminUser) => void;
  onEdit: (user: AdminUser) => void;
  onResetPassword: (user: AdminUser) => void;
  onDisable: (user: AdminUser) => void;
  onEnable: (user: AdminUser) => void;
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
            aria-label={t("admin:users.rowMenu", { name: user.displayName })}
          />
        }
      >
        <MoreHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onOpen(user)}>
          {t("admin:users.actions.details")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onEdit(user)}>
          {t("admin:users.actions.edit")}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onResetPassword(user)}>
          {t("admin:users.actions.resetPassword")}
        </DropdownMenuItem>
        {user.disabledAt === null ? (
          <DropdownMenuItem
            variant="destructive"
            disabled={own}
            title={
              own ? t("admin:users.actions.selfDisableBlocked") : undefined
            }
            onClick={() => {
              if (!own) onDisable(user);
            }}
          >
            {t("admin:users.actions.disable")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onClick={() => onEnable(user)}>
            {t("admin:users.actions.enable")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
