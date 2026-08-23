import { Link, useRouterState } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";

export function AdminTabs() {
  const { t } = useTranslation();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const tabs = [
    {
      to: "/admin/jobs" as const,
      key: "jobs",
      active: pathname.startsWith("/admin/jobs"),
    },
    {
      to: "/admin/users" as const,
      key: "users",
      active: pathname.startsWith("/admin/users"),
    },
    {
      to: "/admin/keys" as const,
      key: "keys",
      active: pathname.startsWith("/admin/keys"),
    },
  ];
  return (
    <nav
      aria-label={t("admin:tabs.label")}
      className="mx-auto flex w-full max-w-(--content-max) gap-1 px-4 pt-4 md:px-6"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          to={tab.to}
          className={cn(
            "whitespace-nowrap rounded-md px-3 py-2 text-sm font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
            tab.active && "bg-muted text-foreground",
          )}
        >
          {t(`admin:tabs.${tab.key}`)}
        </Link>
      ))}
    </nav>
  );
}
