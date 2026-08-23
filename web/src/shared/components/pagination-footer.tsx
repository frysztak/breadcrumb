import { LoaderCircle } from "lucide-react";

import { Button } from "@/shared/components/ui/button";

export function PaginationFooter({
  hasMore,
  isFetchingMore,
  filterActive,
  onLoadMore,
  labels,
}: {
  hasMore: boolean;
  isFetchingMore: boolean;
  filterActive: boolean;
  onLoadMore: () => void;
  labels: {
    fetchingMore: string;
    loadMore: string;
  };
}) {
  if (!hasMore) return null;
  if (!filterActive) {
    return isFetchingMore ? (
      <div className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        {labels.fetchingMore}
      </div>
    ) : null;
  }
  return (
    <div className="flex justify-center py-6">
      <Button
        type="button"
        variant="outline"
        disabled={isFetchingMore}
        onClick={onLoadMore}
      >
        {isFetchingMore ? (
          <LoaderCircle data-icon="inline-start" className="animate-spin" />
        ) : null}
        {labels.loadMore}
      </Button>
    </div>
  );
}
