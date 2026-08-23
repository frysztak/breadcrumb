import {
  Bell,
  Download,
  Library,
  LibraryBig,
  Settings,
  Shield,
  Utensils,
  type LucideIcon,
} from "lucide-react";

// Shell navigation (raz.24 task list + Rail.dc.html). Feature screens are
// placeholder routes until their Phase 1 issues land; the shell routes are
// the contract the feature work fills in.
//
// Labels are i18next KEYS (raz.25), not display strings: components call
// t() at render time so a language switch re-renders the whole shell.
export interface NavItem {
  to: string;
  labelKey: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

export interface NavSection {
  labelKey?: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    labelKey: "common:nav.main",
    items: [
      { to: "/library", labelKey: "library:title", icon: Library },
      { to: "/inbox", labelKey: "inbox:title", icon: Download },
      { to: "/foods", labelKey: "foods:title", icon: Utensils },
      { to: "/collections", labelKey: "collections:title", icon: LibraryBig },
    ],
  },
  {
    labelKey: "common:nav.instance",
    items: [
      { to: "/notifications", labelKey: "common:notifications", icon: Bell },
      { to: "/settings", labelKey: "settings:title", icon: Settings },
      {
        to: "/admin/jobs",
        labelKey: "admin:title",
        icon: Shield,
        adminOnly: true,
      },
    ],
  },
];

/** One crumb in the top-bar trail. `to` makes it a link; the section root
 * ("Library") points at /library, so every crumb above the current page is
 * navigable (the mockups draw all non-final crumbs as click targets). The
 * final crumb is rendered as the current page and never links. Values are
 * i18next keys. */
export interface Crumb {
  labelKey: string;
  to?: string;
}

/** Breadcrumb trail per path, mirroring the mockups' crumb arrays
 * (crumbsLibrary = [Library, All recipes], crumbsInbox = [Library, Import
 * inbox]). Main-section pages sit under the "Library" root; Instance pages
 * stand alone. Detail surfaces (/recipes/$id, /review/$jobId) extend their
 * trail from the active detail route's loader data. */
export const PATH_CRUMBS: Record<string, Crumb[]> = {
  "/library": [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "library:title" },
  ],
  "/inbox": [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "inbox:title" },
  ],
  "/foods": [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "foods:title" },
  ],
  "/collections": [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "collections:title" },
  ],
  "/capture": [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "common:addRecipe" },
  ],
  "/notifications": [{ labelKey: "common:notifications" }],
  "/settings": [{ labelKey: "settings:title" }],
  "/admin/jobs": [
    { labelKey: "admin:title", to: "/admin/jobs" },
    { labelKey: "admin:jobs.title" },
  ],
  "/admin/users": [
    { labelKey: "admin:title", to: "/admin/jobs" },
    { labelKey: "admin:users.title" },
  ],
  "/admin/keys": [
    { labelKey: "admin:title", to: "/admin/jobs" },
    { labelKey: "admin:keys.title" },
  ],
};

/** Trails for the two parameterised detail routes, as a static prefix plus
 * the record title supplied by the active route loader.
 *
 * Screen 5a's crumbsDetail is three levels — Library / All recipes / Miso
 * butter udon — so the recipe's own title IS the third level, and
 * `fallbackKey` only stands in while the query is still in flight. 3c's
 * crumbsReview is Import inbox / Review / Nan's ginger loaf: "Review" is a
 * level of its own, so the title appends to a two-crumb prefix. */
export interface DetailTrail {
  prefix: Crumb[];
  /** Rendered as the final crumb until the page publishes a title. */
  fallbackKey?: string;
}

export const RECIPE_TRAIL: DetailTrail = {
  prefix: [
    { labelKey: "common:library", to: "/library" },
    { labelKey: "library:title", to: "/library" },
  ],
  fallbackKey: "recipe:title",
};

export const REVIEW_TRAIL: DetailTrail = {
  prefix: [
    { labelKey: "inbox:title", to: "/inbox" },
    { labelKey: "review:title" },
  ],
};

export const ADMIN_JOB_TRAIL: DetailTrail = {
  prefix: [
    { labelKey: "admin:title", to: "/admin/jobs" },
    { labelKey: "admin:jobs.title", to: "/admin/jobs" },
  ],
  fallbackKey: "admin:jobs.detail.title",
};
