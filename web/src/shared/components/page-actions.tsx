import * as React from "react";
import { createPortal } from "react-dom";

/** Screen 5a puts a page's own actions in the 56px top bar, not in the page
 * body. The bar lives in AppShell and the page that owns those actions is
 * several routes down, so the bar publishes a DOM node and pages portal
 * into it — a node rather than shared React state, because passing an
 * element through context would re-fire an effect on every parent render. */
const PageActionsContext = React.createContext<HTMLElement | null>(null);

/** False only when no provider is mounted at all — Storybook and the unit
 * tests render feature surfaces bare. That case renders the actions inline
 * so they stay reachable; "provider mounted, outlet node not attached yet"
 * still renders nothing, so the real shell never flashes them into the page
 * body for a frame before the portal opens. */
const HasPageActionsContext = React.createContext(false);

export function PageActionsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [node, setNode] = React.useState<HTMLElement | null>(null);
  return (
    <HasPageActionsContext.Provider value={true}>
      <PageActionsSetterContext.Provider value={setNode}>
        <PageActionsContext.Provider value={node}>
          {children}
        </PageActionsContext.Provider>
      </PageActionsSetterContext.Provider>
    </HasPageActionsContext.Provider>
  );
}

const PageActionsSetterContext = React.createContext<
  (node: HTMLElement | null) => void
>(() => {});

/** Rendered once, by TopBar. Empty until a page fills it — the bar's
 * fallback action keys off `:empty` via the peer-empty variant. */
export function PageActionsOutlet({ className }: { className?: string }) {
  const setNode = React.useContext(PageActionsSetterContext);
  return <div ref={setNode} className={className} />;
}

/** Rendered by a page. Its children appear in the top bar. */
export function PageActions({ children }: { children: React.ReactNode }) {
  const node = React.useContext(PageActionsContext);
  const hasOutlet = React.useContext(HasPageActionsContext);
  if (node === null) {
    return hasOutlet ? null : <>{children}</>;
  }
  return createPortal(children, node);
}
