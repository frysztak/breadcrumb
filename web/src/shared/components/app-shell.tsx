import * as React from "react";
import {
  Link,
  Outlet,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { LogOut, Plus } from "lucide-react";

import { api } from "@/trpc/client";
import { useAuth } from "@/features/auth/use-auth";
import { NAV_SECTIONS, type NavItem } from "@/shared/lib/nav";
import { queryClient } from "@/shared/lib/query-client";
import { useEventStream } from "@/shared/hooks/use-event-stream";
import { Avatar, AvatarFallback } from "@/shared/components/ui/avatar";
import { Badge } from "@/shared/components/ui/badge";
import { Button } from "@/shared/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@/shared/components/ui/sidebar";
import { PageActionsProvider } from "@/shared/components/page-actions";
import { PageCrumbProvider } from "@/shared/components/page-crumbs";
import { TopBar } from "@/shared/components/top-bar";
import { Wordmark } from "@/shared/components/logo";
import { OfflineBanner } from "@/features/pwa/offline-banner";

function NavEntry({ item, badgeCount }: { item: NavItem; badgeCount: number }) {
  const { t } = useTranslation();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const Icon = item.icon;
  const label = t(item.labelKey);
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        isActive={pathname === item.to}
        render={<Link to={item.to} />}
        tooltip={label}
      >
        <Icon />
        <span>{label}</span>
      </SidebarMenuButton>
      {(item.to === "/notifications" || item.to === "/inbox") &&
      badgeCount > 0 ? (
        <SidebarMenuBadge
          title={
            item.to === "/inbox"
              ? t("inbox:badge", { count: badgeCount })
              : t("common:unreadCount", { count: badgeCount })
          }
        >
          {badgeCount}
        </SidebarMenuBadge>
      ) : null}
    </SidebarMenuItem>
  );
}

function SidebarNav() {
  const { t } = useTranslation();
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  const href = useRouterState({ select: (state) => state.location.href });
  const { user } = useAuth();

  // SidebarProvider survives client-side navigation, so its mobile Sheet
  // state does too. Close it whenever the destination changes, including
  // links outside the rail and programmatic router navigations.
  React.useEffect(() => {
    setOpenMobile(false);
  }, [href, setOpenMobile]);
  // Both numbers come from the server, not local increments: opening another
  // tab or receiving an SSE replay cannot drift the rail badge. The event
  // stream invalidates these query keys without introducing polling.
  const { data: unread = 0 } = useQuery(
    api.notifications.unreadCount.queryOptions(),
  );
  const { data: needsReview = 0 } = useQuery(
    api.jobs.needsReviewCount.queryOptions(),
  );
  const logout = useMutation(
    api.auth.logout.mutationOptions({
      onSuccess: () => {
        // Wipe the whole cache: sign out as A, sign in as B on the same
        // browser — stale per-user entries must not serve B before
        // revalidation.
        queryClient.clear();
        void router.navigate({ to: "/login" });
      },
    }),
  );
  const { data: health } = useQuery(api.health.ping.queryOptions());
  const initials = (user?.displayName ?? user?.email ?? "")
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <Sidebar
      data-print-chrome
      collapsible="offcanvas"
      className="border-r border-sidebar-border bg-sidebar"
    >
      <SidebarHeader className="p-0">
        <Wordmark className="flex h-(--topbar-height) flex-none items-center gap-[9px] border-b border-sidebar-border px-4 text-sidebar-foreground" />
      </SidebarHeader>
      <SidebarContent>
        <div className="px-3 pt-4 pb-3">
          <Button render={<Link to="/capture" />} className="w-full">
            <Plus data-icon="inline-start" />
            {t("common:addRecipe")}
          </Button>
        </div>
        {NAV_SECTIONS.map((section) => (
          <SidebarGroup key={section.labelKey ?? "main"}>
            {section.labelKey ? (
              <SidebarGroupLabel>{t(section.labelKey)}</SidebarGroupLabel>
            ) : null}
            <SidebarMenu>
              {section.items
                .filter((item) => !item.adminOnly || user?.role === "admin")
                .map((item) => (
                  <NavEntry
                    key={item.to}
                    item={item}
                    badgeCount={
                      item.to === "/inbox"
                        ? needsReview + unread
                        : item.to === "/notifications"
                          ? unread
                          : 0
                    }
                  />
                ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="flex flex-col gap-2.5 border-t border-sidebar-border p-4 pt-3">
        {user ? (
          <div className="flex items-center gap-2">
            <Avatar className="size-6 flex-none rounded-full border border-sidebar-border">
              <AvatarFallback className="bg-transparent text-[10px] font-semibold text-muted-foreground">
                {initials}
              </AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1 truncate text-[13px] font-medium leading-[18px] text-(--crumb-300)">
              {user.displayName ?? user.email}
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("common:signOut")}
              title={t("common:signOut")}
              className="hover:bg-sidebar-accent hover:text-sidebar-accent-foreground dark:hover:bg-sidebar-accent dark:hover:text-sidebar-accent-foreground"
              onClick={() => logout.mutate()}
            >
              <LogOut />
            </Button>
          </div>
        ) : null}
        <Badge
          variant="outline"
          className="w-fit font-mono text-[11px] text-muted-foreground"
        >
          {health ? `v${health.version}` : "…"}
        </Badge>
      </SidebarFooter>
    </Sidebar>
  );
}

/** Authenticated shell (route _app): fixed 248px rail on desktop
 * (collapsible="offcanvas" → Sheet drawer + hamburger trigger on mobile),
 * 56px top bar, scrollable content capped at --content-max. Owns the live
 * event stream so the inbox and notification badge update without polling. */
export function AppShell() {
  useEventStream();
  return (
    // h-svh gives the wrapper a definite height; the offcanvas Sidebar is
    // position:fixed, so without it the layout column has no reference
    // height and the rail hugs its content instead of filling the viewport.
    <SidebarProvider className="h-svh">
      <SidebarNav />
      <SidebarInset>
        <PageActionsProvider>
          <PageCrumbProvider>
            <TopBar />
            {/* Honest offline notice (2dn.15): the precached shell renders, but
            recipe data is online-only in Phase 1 — say so. */}
            <OfflineBanner />
            {/* SidebarInset already renders <main> — a second <main> would be
            duplicate landmarks for screen readers. */}
            {/* A flex column, not a block scroller: a route that wants to
            fill the viewport (the recipe detail surface) can then say
            flex-1 instead of h-full, which would resolve against a parent
            whose computed height is auto and silently fall back to content
            size. Routes that do not opt in size to their content exactly as
            before and scroll here. */}
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
              <Outlet />
            </div>
          </PageCrumbProvider>
        </PageActionsProvider>
      </SidebarInset>
    </SidebarProvider>
  );
}
