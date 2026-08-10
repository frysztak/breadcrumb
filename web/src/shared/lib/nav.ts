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
      { to: "/admin", labelKey: "admin:title", icon: Shield, adminOnly: true },
    ],
  },
];

/** Section title for the top-bar breadcrumb, keyed by path. */
export const PATH_TITLES: Record<string, string> = {
  "/library": "library:title",
  "/inbox": "inbox:title",
  "/foods": "foods:title",
  "/collections": "collections:title",
  "/notifications": "common:notifications",
  "/settings": "settings:title",
  "/admin": "admin:title",
  "/capture": "common:addRecipe",
};

/** Breadcrumb trail per path, mirroring the mockup's crumbsInbox
 * ([{ Library }, { Import inbox }]). Main-section pages sit under the
 * "Library" root; Instance pages stand alone. Values are i18next keys. */
export const PATH_CRUMBS: Record<
  string,
  { labelKey: string; parentKey?: string }
> = {
  "/library": { labelKey: "library:title", parentKey: "common:library" },
  "/inbox": { labelKey: "inbox:title", parentKey: "common:library" },
  "/foods": { labelKey: "foods:title", parentKey: "common:library" },
  "/collections": {
    labelKey: "collections:title",
    parentKey: "common:library",
  },
  "/capture": { labelKey: "common:addRecipe", parentKey: "common:library" },
  "/notifications": { labelKey: "common:notifications" },
  "/settings": { labelKey: "settings:title" },
  "/admin": { labelKey: "admin:title" },
};
