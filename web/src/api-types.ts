// Type-only import from the api workspace (TECH_DESIGN T5: tRPC gives
// end-to-end types by import; `import type` erases at compile time so no
// server code enters the bundle). Proves the api package's `exports.types`
// entry resolves from a client workspace.
import type { AppRouter } from "@breadcrumb/api";

// Reference the type so a future bundler/typechecker can't tree-shake the
// proof away; the emitted JS (if any) contains zero imports from the api.
export type ApiRouter = AppRouter;
