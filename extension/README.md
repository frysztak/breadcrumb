# Breadcrumb browser extension

The extension is a Manifest V3 popup built with plain TypeScript, Vite, and
CRXJS. It has no content script. The popup reads the active tab and sends its
URL to `capture.fromUrl` using a capture-scoped API token.

## Build

```sh
# Chromium
just build-extension

# Firefox
just build-extension-firefox
```

The unpackable directory is `extension/dist/`. Chromium produces
`extension/dist/breadcrumb-extension.zip`; Firefox produces
`extension/dist/breadcrumb-extension-firefox.zip`. Do not install the
Chromium archive in Firefox: it uses `background.service_worker`, while the
Firefox build uses `background.scripts`.

The popup and Options page bundle the app's Figtree/Newsreader fonts, warm
night palette, and ribbon icon. The same icon is declared at the browser's
16/32/48/128px extension icon sizes.

On first save, the Options page requests host access for the configured
`http(s)` origin only. The manifest does not grant `<all_urls>` or any host at
install time. Firefox does not support ports in host permission patterns, so
Firefox requests the configured host without its port; Chromium keeps the port
when possible. The token is stored in browser extension storage, is sent only
as a Bearer header, and is never rendered in the popup or logged.

## Firefox status

Firefox has a separate MV3 build because Firefox currently rejects the
Chromium `background.service_worker` entry and expects `background.scripts`.
Install `extension/dist/` as a temporary add-on from
`about:debugging#/runtime/this-firefox` (Load Temporary Add-on → choose
`manifest.json`), or install the Firefox ZIP. Do not open `index.html` or
`options.html` directly from the filesystem: extension APIs, including local
storage, are unavailable outside an installed extension. The Options page
reports that setup mistake directly instead of showing a generic storage
error.
