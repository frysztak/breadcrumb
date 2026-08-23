import { createFileRoute } from "@tanstack/react-router";

import { ReviewPage } from "@/features/review";
import { api } from "@/trpc/client";
import { queryClient } from "@/shared/lib/query-client";
import { Skeleton } from "@/shared/components/ui/skeleton";

export const Route = createFileRoute("/_app/review/$jobId")({
  loader: async ({ params }) => {
    try {
      const job = await queryClient.ensureQueryData(
        api.jobs.byId.queryOptions({ id: params.jobId }),
      );
      if (job.recipeId === null) return { pageCrumb: null };
      const recipe = await queryClient.ensureQueryData(
        api.recipes.byId.queryOptions({ id: job.recipeId }),
      );
      return { pageCrumb: recipe.title };
    } catch {
      return { pageCrumb: null };
    }
  },
  pendingComponent: ReviewPending,
  component: ReviewRoute,
});

function ReviewPending() {
  return (
    <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5 px-4 pt-8 md:px-6">
      <Skeleton className="h-20 w-full rounded-xl" />
      <Skeleton className="h-44 w-full rounded-xl" />
      <Skeleton className="h-44 w-full rounded-xl" />
    </div>
  );
}

function ReviewRoute() {
  const { jobId } = Route.useParams();
  return <ReviewPage jobId={jobId} />;
}
