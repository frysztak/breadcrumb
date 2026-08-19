/**
 * MV3 manifest for the browser extension.
 *
 * Host access is optional on purpose: the extension asks for one origin after
 * the user enters it in Options instead of shipping an all-sites grant.
 */
const isFirefox = process.env.EXTENSION_BROWSER === "firefox";

const manifest = {
  manifest_version: 3,
  name: "Breadcrumb",
  description: "Save the current page to your Breadcrumb recipe inbox.",
  version: "0.1.0",
  action: {
    default_title: "Save to Breadcrumb",
    default_popup: "index.html",
  },
  options_ui: {
    page: "options.html",
    open_in_tab: true,
  },
  // Firefox has MV3 background-service-worker support disabled. Its MV3
  // format uses a non-persistent background script instead; build the two
  // manifests separately so Chrome never receives the Firefox-only shape.
  background: isFirefox
    ? { scripts: ["src/background.ts"] }
    : { service_worker: "src/background.ts", type: "module" },
  permissions: ["activeTab", "storage"],
  // Chrome requires host patterns to be declared before permissions.request()
  // can ask for one. The installed permission is always the exact origin the
  // user configured; no host permission is granted at install time.
  optional_host_permissions: ["http://*/*", "https://*/*"],
};

export default manifest;
