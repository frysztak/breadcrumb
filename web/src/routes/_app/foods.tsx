import { createFileRoute } from "@tanstack/react-router";

import { FoodsPage } from "@/features/foods";

export const Route = createFileRoute("/_app/foods")({
  component: FoodsPage,
});
