import { useInfiniteQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { LoaderCircle, Pencil } from "lucide-react";

import { formatDateTime } from "@/i18n/format";
import { api } from "@/trpc/client";
import { Button } from "@/shared/components/ui/button";
import { Badge } from "@/shared/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/shared/components/ui/sheet";
import { QueryErrorState } from "@/shared/components/query-error-state";

import { KeysList } from "./keys-list";
import type { AdminToken, AdminUser } from "./admin-utils";

const EMPTY_USER_ID = "00000000-0000-0000-0000-000000000000";

export function UserDrawer({
  user,
  open,
  onClose,
  onEdit,
  onRevokeToken,
}: {
  user: AdminUser | null;
  open: boolean;
  onClose: () => void;
  onEdit: (user: AdminUser) => void;
  onRevokeToken: (token: AdminToken) => void;
}) {
  const { t } = useTranslation();
  const tokens = useInfiniteQuery({
    ...api.admin.tokens.list.infiniteQueryOptions(
      { userId: user?.id ?? EMPTY_USER_ID, limit: 50 },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
    enabled: open && user !== null,
  });
  const rows = tokens.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <Sheet
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-lg">
        <SheetHeader>
          <div className="flex items-start justify-between gap-3 pr-8">
            <div className="min-w-0">
              <SheetTitle className="truncate">
                {user?.displayName ?? "—"}
              </SheetTitle>
              <SheetDescription className="truncate">
                {user?.email ?? "—"}
              </SheetDescription>
            </div>
            {user !== null ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onEdit(user)}
              >
                <Pencil data-icon="inline-start" />
                {t("admin:users.actions.edit")}
              </Button>
            ) : null}
          </div>
        </SheetHeader>
        {user !== null ? (
          <div className="flex flex-col gap-5 px-4 pb-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={user.role === "admin" ? "primary" : "secondary"}>
                {t(`admin:users.roles.${user.role}`)}
              </Badge>
              {user.disabledAt === null ? (
                <Badge variant="success">
                  {t("admin:users.status.active")}
                </Badge>
              ) : (
                <Badge variant="warning">
                  {t("admin:users.status.disabled", {
                    date: formatDateTime(user.disabledAt, {
                      dateStyle: "medium",
                    }),
                  })}
                </Badge>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/40 p-3 text-sm">
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("admin:users.fields.language")}
                </p>
                <p className="font-medium">
                  {t(`admin:users.languages.${user.uiLanguage}`)}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">
                  {t("admin:users.fields.units")}
                </p>
                <p className="font-medium">
                  {t(`admin:users.units.${user.unitPref}`)}
                </p>
              </div>
              <div className="col-span-2">
                <p className="text-xs text-muted-foreground">
                  {t("admin:users.columns.created")}
                </p>
                <p className="font-medium">
                  {formatDateTime(user.createdAt, { dateStyle: "medium" })}
                </p>
              </div>
            </div>
            <section className="flex flex-col gap-3">
              <div>
                <h2 className="font-heading text-base font-medium">
                  {t("admin:users.drawer.tokensTitle")}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("admin:users.drawer.tokensHint")}
                </p>
              </div>
              {tokens.isError ? (
                <QueryErrorState onRetry={() => tokens.refetch()} />
              ) : null}
              {!tokens.isError ? (
                <KeysList tokens={rows} compact onRevoke={onRevokeToken} />
              ) : null}
              {tokens.hasNextPage ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={tokens.isFetchingNextPage}
                  onClick={() => void tokens.fetchNextPage()}
                >
                  {tokens.isFetchingNextPage ? (
                    <LoaderCircle
                      data-icon="inline-start"
                      className="animate-spin"
                    />
                  ) : null}
                  {t("admin:keys.loadMore")}
                </Button>
              ) : null}
            </section>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
