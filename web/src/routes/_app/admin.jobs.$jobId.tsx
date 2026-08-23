import { createFileRoute } from "@tanstack/react-router";

import { JobDetailPage } from "@/features/admin";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/admin/jobs/$jobId")({
  loader: async ({ params }) => {
    try {
      const job = await queryClient.ensureQueryData(
        api.admin.jobs.byId.queryOptions({ id: params.jobId }),
      );
      return { pageCrumb: job.inputRef ?? job.id };
    } catch {
      return { pageCrumb: null };
    }
  },
  pendingComponent: AdminJobPending,
  component: AdminJobRoute,
});

function AdminJobPending() {
  return (
    <div className="mx-auto flex w-full max-w-(--content-max) flex-col gap-5 px-4 pt-7 md:px-6">
      <Skeleton className="h-12 w-2/3" />
      <Skeleton className="h-64 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

function AdminJobRoute() {
  const { jobId } = Route.useParams();
  return <JobDetailPage jobId={jobId} />;
}
