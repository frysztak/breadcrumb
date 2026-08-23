import { Outlet } from "@tanstack/react-router";

import { AdminTabs } from "./admin-tabs";

/** Admin layout: the route guard lives on the parent route; child routes own
 * the Jobs, Users, and API keys surfaces. */
export function AdminPage() {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AdminTabs />
      <Outlet />
    </div>
  );
}

export { JobDetailPage } from "./job-detail-page";
export { JobsPage } from "./jobs-page";
export { KeysPage } from "./keys-page";
export { UsersPage } from "./users-page";
