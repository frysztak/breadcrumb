import { Link, useRouterState } from "@tanstack/react-router";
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

/** 56px top bar: breadcrumb trail left, primary action right — the shell
 * chrome from "Breadcrumb Phase 1 Screens.dc.html" (no theme toggle: the DS
 * is dark-only by design and will never grow a light palette). */
export function TopBar() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const crumbs = PATH_CRUMBS[pathname] ?? { label: "Breadcrumb" };

  return (
    <header className="flex h-(--topbar-height) flex-none items-center justify-between gap-4 border-b border-(--crumb-750) bg-background/80 px-6">
      <Breadcrumb>
        <BreadcrumbList>
          {crumbs.parent ? (
            <>
              <BreadcrumbItem>{crumbs.parent}</BreadcrumbItem>
              <BreadcrumbSeparator />
            </>
          ) : null}
          <BreadcrumbItem>
            <BreadcrumbPage>{crumbs.label}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>

      <Button size="sm" render={<Link to="/capture" />}>
        <Plus data-icon="inline-start" />
        Add recipe
      </Button>
    </header>
  );
}
