# Pinrail browser extension

The Pinrail extension for Chromium browsers (Chrome, Edge, Brave, Arc). It
connects to the Pinrail app on this computer and shows your agent sessions
in the browser's side panel.

## Build and load it

```sh
mise run build:extension
```

The build is written to `extension/dist`. To load it, open
`chrome://extensions`, turn on **Developer mode**, click **Load unpacked**
and choose `extension/dist`. The extension's id is
`ompeehkpcmgjbffafjikiobifcjnnffg` on every computer, because the manifest
has a fixed `key`.

The extension looks for the app on port 4747. If the app uses another port,
set it on the extension's options page.

## Pick elements

Press **Pick** in the side panel, or `Alt+Shift+P` on the page, to start
picking. A highlight follows the pointer and shows the element's tag, its id
or first class, and its size.

- Click an element to pick it. The page does not receive the click.
- Drag to pick a rectangular region.
- Press Arrow Up to highlight the parent element, and Arrow Down to return
  to the child.
- Press Escape to end picking.

The panel shows the selector of the last pick. The **Pick** button works on
pages served from this computer (`localhost` and `127.0.0.1`). On any other
page, start picking with the shortcut. You can change the shortcut at
`chrome://extensions/shortcuts`.

## Work on it

```sh
mise run dev:extension
```

This builds the extension into `extension/dist` for development and
rebuilds it whenever a file changes. Load `extension/dist` once as an
unpacked extension, as above. After each rebuild the side panel loads
again by itself. When the service worker, the picker or the manifest
changed, the whole extension reloads, which closes the side panel: open it
again from the toolbar button.

## Test it

```sh
mise run test:extension
```

This runs the type check and the unit tests, builds the extension, and loads
it into Playwright's Chromium against a headless Pinrail server
(`e2e/extension/`).

## Release it

The extension is released with the app and carries the app's version.
`scripts/set-version.mjs` sets it in `public/manifest.json` and
`package.json`; a prerelease's full name goes in the manifest's
`version_name`, since Chrome takes only numbers as the version. The release
workflow builds the extension and attaches `pinrail-extension-<version>.zip`
to the draft release.

To publish a release to the Chrome Web Store, upload that zip in the
developer dashboard. The first upload gives the store's public key for the
extension: put it in `public/manifest.json` as `key`, in place of the
development key, so that unpacked builds keep the store's extension id.
