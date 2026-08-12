import { createFileRoute } from "@tanstack/react-router";

import { ReviewPage } from "@/features/review";

export const Route = createFileRoute("/_app/review/$jobId")({
  component: ReviewRoute,
});

function ReviewRoute() {
  const { jobId } = Route.useParams();
  return <ReviewPage jobId={jobId} />;
}
