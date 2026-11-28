import * as React from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import {
  ADMIN_JOB_TRAIL,
  PATH_CRUMBS,
  RECIPE_TRAIL,
  REVIEW_TRAIL,
} from "@/shared/lib/nav";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/shared/components/ui/breadcrumb";
import { Button } from "@/shared/components/ui/button";
import { PageActionsOutlet } from "@/shared/components/page-actions";
import { SidebarTrigger } from "@/shared/components/ui/sidebar";

/** 56px top bar: breadcrumb trail left, primary action right — the shell
 * chrome from "Breadcrumb Phase 1 Screens.dc.html" (no theme toggle: the DS
 * is dark-only by design and will never grow a light palette). Breadcrumb
 * labels are i18next keys resolved at render (raz.25). */
export function TopBar() {
  const { t } = useTranslation();
  // The pathname comes from the committed leaf match, the same object the
  // title below is read from. location.pathname flips as soon as navigation
  // starts while `matches` keep the previous leaf until its loader resolves,
  // and resolvedLocation commits in a separate store update. Either one,
  // mixed with match data, briefly built a recipe trail with no title and
  // flashed the generic fallback ("Recipe"). Index routes carry a trailing
  // slash ("/recipes/<id>/"), so strip it to match PATH_CRUMBS keys.
  const pathname = useRouterState({
    select: (s) => {
      const path = s.matches.at(-1)?.pathname ?? s.location.pathname;
      return path.length > 1 ? path.replace(/\/$/, "") : path;
    },
  });
  // Detail titles come from the active route loader, so the top bar reads
  // committed match data instead of waiting for a leaf effect to notify it.
  const pageCrumb = useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      const data = match?.loaderData as
        { pageCrumb?: string | null } | undefined;
      return data?.pageCrumb ?? null;
    },
  });
  // Deliberately-broken fallback: an unmapped route must be OBVIOUS (the
  // key renders raw — "common:breadcrumb" — instead of a plausible label
  // that masks a missing PATH_CRUMBS entry during review).
  const trail: { label: string; to?: string }[] = (() => {
    const detail = pathname.startsWith("/review/")
      ? REVIEW_TRAIL
      : pathname.startsWith("/recipes/")
        ? RECIPE_TRAIL
        : pathname.startsWith("/admin/jobs/")
          ? ADMIN_JOB_TRAIL
          : null;
    const statics = detail?.prefix ?? PATH_CRUMBS[pathname];
    const resolved = (statics ?? [{ labelKey: "common:breadcrumb" }]).map(
      (crumb) => ({ label: t(crumb.labelKey), to: crumb.to }),
    );
    if (detail === null) return resolved;
    // The record title is already a display string — never an i18next key,
    // so it must not go through t() (a title containing a colon would
    // otherwise be read as "namespace:key" and come back mangled).
    const tail =
      pageCrumb ??
      (detail.fallbackKey === undefined ? null : t(detail.fallbackKey));
    return tail === null ? resolved : [...resolved, { label: tail }];
  })();

  return (
    <header
      data-print-chrome
      className="flex h-(--topbar-height) flex-none items-center gap-2 border-b border-(--crumb-750) bg-background/80 px-4 md:px-6"
    >
      {/* Mobile-only: opens the offcanvas Sheet drawer (collapsible="offcanvas").
          Hidden on desktop where the 248px rail is always visible. */}
      <SidebarTrigger className="md:hidden" />
      <Breadcrumb className="min-w-0">
        {/* Mobile shows the current page title only: the full trail wraps
            to three lines in the 56px bar, and the drawer already covers
            upward navigation. Desktop keeps the whole trail. */}
        <BreadcrumbList className="flex-nowrap md:flex-wrap">
          {trail.map((crumb, index) => {
            const last = index === trail.length - 1;
            return (
              <React.Fragment key={`${crumb.label}-${index}`}>
                <BreadcrumbItem
                  className={last ? "min-w-0" : "hidden min-w-0 md:inline-flex"}
                >
                  {last ? (
                    <BreadcrumbPage className="truncate text-sm md:text-xs">
                      {crumb.label}
                    </BreadcrumbPage>
                  ) : crumb.to === undefined || crumb.to === pathname ? (
                    // The section root on its own page: still a level, but
                    // linking it back to where you already are is noise.
                    <span className="text-(--text-muted)">{crumb.label}</span>
                  ) : (
                    <BreadcrumbLink render={<Link to={crumb.to} />}>
                      {crumb.label}
                    </BreadcrumbLink>
                  )}
                </BreadcrumbItem>
                {last ? null : (
                  <BreadcrumbSeparator className="hidden md:flex" />
                )}
              </React.Fragment>
            );
          })}
        </BreadcrumbList>
      </Breadcrumb>

      {/* Screen 5a: the bar's right-hand side belongs to the page's own
          actions (Edit, overflow). Pages that publish none fall back to the
          global add action — peer-empty keys off the outlet actually being
          empty, so no shared state is needed to coordinate the two. */}
      <PageActionsOutlet className="peer ml-auto flex items-center gap-2" />
      <Button
        size="sm"
        render={<Link to="/capture" />}
        className="ml-auto hidden peer-empty:inline-flex"
      >
        <Plus data-icon="inline-start" />
        {t("common:addRecipe")}
      </Button>
    </header>
  );
}
