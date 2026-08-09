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
export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  adminOnly?: boolean;
}

export interface NavSection {
  label?: string;
  items: NavItem[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    label: "Main",
    items: [
      { to: "/library", label: "All recipes", icon: Library },
      { to: "/inbox", label: "Import inbox", icon: Download },
      { to: "/foods", label: "Foods", icon: Utensils },
      { to: "/collections", label: "Collections", icon: LibraryBig },
    ],
  },
  {
    label: "Instance",
    items: [
      { to: "/notifications", label: "Notifications", icon: Bell },
      { to: "/settings", label: "Settings", icon: Settings },
      { to: "/admin", label: "Admin", icon: Shield, adminOnly: true },
    ],
  },
];

/** Section title for the top-bar breadcrumb, keyed by path. */
export const PATH_TITLES: Record<string, string> = {
  "/library": "All recipes",
  "/inbox": "Import inbox",
  "/foods": "Foods",
  "/collections": "Collections",
  "/notifications": "Notifications",
  "/settings": "Settings",
  "/admin": "Admin",
  "/capture": "Add recipe",
};

/** Breadcrumb trail per path, mirroring the mockup's crumbsInbox
 * ([{ Library }, { Import inbox }]). Main-section pages sit under the
 * "Library" root; Instance pages stand alone. */
export const PATH_CRUMBS: Record<string, { label: string; parent?: string }> = {
  "/library": { label: "All recipes", parent: "Library" },
  "/inbox": { label: "Import inbox", parent: "Library" },
  "/foods": { label: "Foods", parent: "Library" },
  "/collections": { label: "Collections", parent: "Library" },
  "/capture": { label: "Add recipe", parent: "Library" },
  "/notifications": { label: "Notifications" },
  "/settings": { label: "Settings" },
  "/admin": { label: "Admin" },
};
