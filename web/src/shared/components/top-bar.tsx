import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";

import { PATH_CRUMBS } from "@/shared/lib/nav";
import {
  Breadcrumb,
  BreadcrumbItem,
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
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // Deliberately-broken fallback: an unmapped route must be OBVIOUS (the
  // key renders raw — "common:breadcrumb" — instead of a plausible label
  // that masks a missing PATH_CRUMBS entry during review).
  const crumbs =
    PATH_CRUMBS[pathname] ??
    (pathname.startsWith("/review/")
      ? { labelKey: "review:title", parentKey: "inbox:title" }
      : pathname.startsWith("/recipes/")
        ? { labelKey: "recipe:title", parentKey: "common:library" }
        : { labelKey: "common:breadcrumb" });

  return (
    <header
      data-print-chrome
      className="flex h-(--topbar-height) flex-none items-center gap-2 border-b border-(--crumb-750) bg-background/80 px-4 md:px-6"
    >
      {/* Mobile-only: opens the offcanvas Sheet drawer (collapsible="offcanvas").
          Hidden on desktop where the 248px rail is always visible. */}
      <SidebarTrigger className="md:hidden" />
      <Breadcrumb>
        <BreadcrumbList>
          {crumbs.parentKey ? (
            <>
              <BreadcrumbItem>{t(crumbs.parentKey)}</BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          ) : null}
          <BreadcrumbItem>
            <BreadcrumbPage>{t(crumbs.labelKey)}</BreadcrumbPage>
          </BreadcrumbItem>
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
