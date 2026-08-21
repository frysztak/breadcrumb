import * as React from "react";

/**
 * The last breadcrumb on a detail surface is the record's own title —
 * "Miso butter udon" in screen 5a, "Nan's ginger loaf" in 3c — and only the
 * page that loaded the record knows it. The top bar lives in AppShell,
 * several routes up, so the page publishes the label here and the bar reads
 * it.
 *
 * Unlike PageActions this is plain state, not a portal: the trail is a
 * string the bar has to weave into its own <ol>, not an opaque subtree.
 */
const PageCrumbContext = React.createContext<string | null>(null);

const SetPageCrumbContext = React.createContext<(label: string | null) => void>(
  () => {},
);

export function PageCrumbProvider({ children }: { children: React.ReactNode }) {
  const [label, setLabel] = React.useState<string | null>(null);
  return (
    <SetPageCrumbContext.Provider value={setLabel}>
      <PageCrumbContext.Provider value={label}>
        {children}
      </PageCrumbContext.Provider>
    </SetPageCrumbContext.Provider>
  );
}

/** Read by TopBar. Null on every page that publishes nothing. */
export function usePageCrumb(): string | null {
  return React.useContext(PageCrumbContext);
}

/** Rendered by a detail page once its record has loaded. Clearing on unmount
 * is what stops a stale title trailing onto the next route: React runs the
 * outgoing tree's cleanups before the incoming tree's effects, so navigating
 * straight from one recipe to another still ends on the new title. */
export function PageCrumb({ label }: { label: string }) {
  const setLabel = React.useContext(SetPageCrumbContext);
  React.useEffect(() => {
    setLabel(label);
    return () => setLabel(null);
  }, [label, setLabel]);
  return null;
}
