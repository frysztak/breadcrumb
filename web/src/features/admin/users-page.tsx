import * as React from "react";
import { useInfiniteQuery, useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import { useAuth } from "@/features/auth/use-auth";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { useDebouncedValue } from "@/shared/hooks/use-debounced-value";
import { PaginationFooter } from "@/shared/components/pagination-footer";
import { QueryErrorState } from "@/shared/components/query-error-state";
import { Input } from "@/shared/components/ui/input";
import { Button } from "@/shared/components/ui/button";
import { Skeleton } from "@/shared/components/ui/skeleton";
import { toast } from "@/shared/components/ui/toast";

import { errorCode, type AdminToken, type AdminUser } from "./admin-utils";
import {
  AddUserDialog,
  DisableUserDialog,
  EditUserDialog,
  ResetPasswordDialog,
  RevokeKeyDialog,
  type EditUserValues,
  type NewUserValues,
} from "./user-dialogs";
import { UserDrawer } from "./user-drawer";
import { UsersTable } from "./users-table";

export function UsersPage() {
  const { t } = useTranslation();
  const { user: currentUser } = useAuth();
  const [search, setSearch] = React.useState("");
  const debouncedSearch = useDebouncedValue(search, 300);
  const users = useInfiniteQuery(
    api.admin.users.list.infiniteQueryOptions(
      {
        q: debouncedSearch.trim() === "" ? undefined : debouncedSearch.trim(),
        limit: 25,
      },
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const rows = users.data?.pages.flatMap((page) => page.items) ?? [];

  const [addOpen, setAddOpen] = React.useState(false);
  const [addError, setAddError] = React.useState<"conflict" | "generic" | null>(
    null,
  );
  const [editUser, setEditUser] = React.useState<AdminUser | null>(null);
  const [editError, setEditError] = React.useState<"generic" | null>(null);
  const [resetUser, setResetUser] = React.useState<AdminUser | null>(null);
  const [resetError, setResetError] = React.useState<"generic" | null>(null);
  const [confirmUser, setConfirmUser] = React.useState<{
    user: AdminUser;
    mode: "disable" | "enable";
  } | null>(null);
  const [drawerUser, setDrawerUser] = React.useState<AdminUser | null>(null);
  const [revokeToken, setRevokeToken] = React.useState<AdminToken | null>(null);

  const createUser = useMutation(api.admin.users.create.mutationOptions());
  const updateUser = useMutation(api.admin.users.update.mutationOptions());
  const disableUser = useMutation(api.admin.users.disable.mutationOptions());
  const enableUser = useMutation(api.admin.users.enable.mutationOptions());
  const resetPassword = useMutation(
    api.admin.users.resetPassword.mutationOptions(),
  );
  const revoke = useMutation(api.admin.tokens.revoke.mutationOptions());

  const refreshUsers = async () => {
    await queryClient.invalidateQueries(api.admin.users.pathFilter());
    await queryClient.invalidateQueries(api.admin.tokens.pathFilter());
  };

  const submitAdd = async (values: NewUserValues) => {
    setAddError(null);
    try {
      await createUser.mutateAsync(values);
      setAddOpen(false);
      toast.add({ type: "success", title: t("admin:users.success.created") });
      await refreshUsers();
    } catch (error) {
      setAddError(errorCode(error) === "CONFLICT" ? "conflict" : "generic");
    }
  };

  const submitEdit = async (values: EditUserValues) => {
    if (editUser === null) return;
    setEditError(null);
    try {
      await updateUser.mutateAsync({ id: editUser.id, ...values });
      setEditUser(null);
      toast.add({ type: "success", title: t("admin:users.success.updated") });
      await refreshUsers();
    } catch {
      setEditError("generic");
    }
  };

  const submitReset = async (password: string) => {
    if (resetUser === null) return;
    setResetError(null);
    try {
      await resetPassword.mutateAsync({
        id: resetUser.id,
        newPassword: password,
      });
      setResetUser(null);
      toast.add({
        type: "success",
        title: t("admin:users.success.passwordReset"),
      });
      await refreshUsers();
    } catch {
      setResetError("generic");
    }
  };

  const confirmAccountState = async () => {
    if (confirmUser === null) return;
    const mutation = confirmUser.mode === "disable" ? disableUser : enableUser;
    try {
      await mutation.mutateAsync({ id: confirmUser.user.id });
      setConfirmUser(null);
      toast.add({
        type: "success",
        title: t(
          confirmUser.mode === "disable"
            ? "admin:users.success.disabled"
            : "admin:users.success.enabled",
        ),
      });
      await refreshUsers();
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  const confirmRevoke = async () => {
    if (revokeToken === null || revoke.isPending) return;
    try {
      await revoke.mutateAsync({ id: revokeToken.id });
      setRevokeToken(null);
      toast.add({ type: "success", title: t("admin:keys.success.revoked") });
      await queryClient.invalidateQueries(api.admin.tokens.pathFilter());
    } catch {
      toast.add({ type: "error", title: t("admin:errors.generic") });
    }
  };

  const openEdit = (user: AdminUser) => {
    setDrawerUser(null);
    setEditError(null);
    setEditUser(user);
  };

  return (
    <>
      <title>{t("admin:users.title")}</title>
      <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 pb-10 md:px-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-medium tracking-tight text-foreground">
              {t("admin:users.title")}
            </h1>
            {!users.isLoading ? (
              <p className="mt-1 text-sm text-muted-foreground">
                {t("admin:users.summary", { count: rows.length })}
              </p>
            ) : null}
          </div>
          <Button type="button" size="sm" onClick={() => setAddOpen(true)}>
            <Plus data-icon="inline-start" />
            {t("admin:users.add")}
          </Button>
        </header>
        <div className="relative w-full max-w-md">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("admin:users.searchPlaceholder")}
            aria-label={t("admin:users.searchPlaceholder")}
          />
        </div>

        {users.isError ? (
          <QueryErrorState onRetry={() => users.refetch()} />
        ) : null}
        {!users.isError && users.isLoading ? <UsersSkeleton /> : null}
        {!users.isError && !users.isLoading ? (
          <UsersTable
            users={rows}
            currentUserId={currentUser?.id ?? null}
            filtered={debouncedSearch.trim() !== ""}
            onOpen={setDrawerUser}
            onEdit={openEdit}
            onResetPassword={(user) => {
              setResetError(null);
              setResetUser(user);
            }}
            onDisable={(user) => setConfirmUser({ user, mode: "disable" })}
            onEnable={(user) => setConfirmUser({ user, mode: "enable" })}
          />
        ) : null}
        <PaginationFooter
          hasMore={users.hasNextPage === true}
          isFetchingMore={users.isFetchingNextPage}
          filterActive
          onLoadMore={() => void users.fetchNextPage()}
          labels={{
            fetchingMore: t("admin:users.fetchingMore"),
            loadMore: t("admin:users.loadMore"),
          }}
        />
      </div>

      <AddUserDialog
        key={addOpen ? "open" : "closed"}
        open={addOpen}
        isPending={createUser.isPending}
        error={addError}
        onOpenChange={(open) => {
          setAddOpen(open);
          if (!open) setAddError(null);
        }}
        onSubmit={(values) => void submitAdd(values)}
      />
      <EditUserDialog
        key={editUser?.id ?? "none"}
        user={editUser}
        open={editUser !== null}
        isPending={updateUser.isPending}
        error={editError}
        onOpenChange={(open) => {
          if (!open) {
            setEditUser(null);
            setEditError(null);
          }
        }}
        onSubmit={(values) => void submitEdit(values)}
      />
      <ResetPasswordDialog
        key={resetUser?.id ?? "none"}
        user={resetUser}
        open={resetUser !== null}
        isPending={resetPassword.isPending}
        error={resetError}
        onOpenChange={(open) => {
          if (!open) {
            setResetUser(null);
            setResetError(null);
          }
        }}
        onSubmit={(password) => void submitReset(password)}
      />
      <DisableUserDialog
        user={confirmUser?.user ?? null}
        mode={confirmUser?.mode ?? "disable"}
        open={confirmUser !== null}
        isPending={disableUser.isPending || enableUser.isPending}
        onOpenChange={(open) => {
          if (!open && !disableUser.isPending && !enableUser.isPending)
            setConfirmUser(null);
        }}
        onConfirm={() => void confirmAccountState()}
      />
      <UserDrawer
        user={drawerUser}
        open={drawerUser !== null}
        onClose={() => setDrawerUser(null)}
        onEdit={openEdit}
        onRevokeToken={setRevokeToken}
      />
      <RevokeKeyDialog
        token={revokeToken}
        open={revokeToken !== null}
        isPending={revoke.isPending}
        onOpenChange={(open) => {
          if (!open && !revoke.isPending) setRevokeToken(null);
        }}
        onConfirm={() => void confirmRevoke()}
      />
    </>
  );
}

function UsersSkeleton() {
  return (
    <div
      role="status"
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-4"
    >
      {Array.from({ length: 7 }, (_, index) => (
        <div
          key={index}
          className="flex items-center gap-4 border-b border-border py-3 last:border-0"
        >
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-3 w-56" />
          </div>
          <Skeleton className="h-5 w-16 rounded-full" />
        </div>
      ))}
    </div>
  );
}
