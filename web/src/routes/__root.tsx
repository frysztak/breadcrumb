import {
  createRootRouteWithContext,
  Outlet,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";

import { Button } from "@/shared/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Toaster } from "@/shared/components/ui/toast";
import { TooltipProvider } from "@/shared/components/ui/tooltip";
import { PwaUpdate } from "@/features/pwa/update-toast";

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
  // Route loaders reject on transient failures (network blip while probing
  // auth.me, API restart). Without this the whole shell drops to the
  // framework's bare error screen with no retry path.
  errorComponent: RootErrorComponent,
});

function RootComponent() {
  return (
    <TooltipProvider>
      {/* PWA update toast (2dn.15): registers the SW once, prompts on
          new deploys. Lives at the root so every route — including the
          signed-out /login and /share/ack — gets updates. */}
      <PwaUpdate />
      <Outlet />
      <Toaster />
    </TooltipProvider>
  );
}

function RootErrorComponent({ error, reset }: ErrorComponentProps) {
  return (
    <div className="flex min-h-dvh items-center justify-center p-8 bg-background">
      <Card className="max-w-sm">
        <CardHeader>
          <CardTitle>Couldn&apos;t load the app</CardTitle>
          {/* Router types boundary errors as unknown: anything can be
              thrown, not just Error instances. */}
          <CardDescription>
            {error instanceof Error ? error.message : String(error)}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button onClick={() => reset()}>Try again</Button>
        </CardContent>
      </Card>
    </div>
  );
}
