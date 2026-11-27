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

## Test it

```sh
mise run test:extension
```

This runs the type check and the unit tests, builds the extension, and loads
it into Playwright's Chromium against a headless Pinrail server
(`e2e/extension/`).
