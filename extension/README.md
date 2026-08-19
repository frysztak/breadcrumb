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

On first save, the Options page requests host access for the configured
`http(s)` origin only. The manifest does not grant `<all_urls>` or any host at
install time. The token is stored in `chrome.storage.local`, is sent only as a
Bearer header, and is never rendered in the popup or logged.

## Firefox status

Firefox has a separate MV3 build because Firefox currently rejects the
Chromium `background.service_worker` entry and expects `background.scripts`.
The Firefox package is built with the command above; browser-specific
permission and service-worker differences should still be regression-tested
before publishing.
