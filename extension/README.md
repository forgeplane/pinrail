# Pinrail browser extension

The Pinrail extension for Chromium browsers (Chrome, Edge, Brave, Arc) and
Firefox. It connects to the Pinrail app on this computer and shows your agent
sessions in the browser's side panel.

## Build and load it

```sh
mise run build:extension
```

The build is written to `extension/dist`. To load it, open
`chrome://extensions`, turn on **Developer mode**, click **Load unpacked**
and choose `extension/dist`. The extension's id is
`njhbicmfpplaomkcjfhilpoalfbcgkjp` on every computer, because the manifest
has a fixed `key`.

The extension looks for the app on port 4747. If the app uses another port,
set it on the extension's options page.

### Build it for Firefox

The build needs Node.js 24 and Zig 0.17, on macOS or Linux. From the root of
the repository, or of the source archive attached to a release:

```sh
sh scripts/ghostty-wasm.sh
cd extension
npm ci
npm run build:firefox
```

The first command builds the terminal's WebAssembly file from the version of
libghostty-vt that `desktop/screen/ghostty.lock` names. The build is written
to `extension/dist-firefox`. To load it in Firefox 140 or later, open
`about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and
choose `extension/dist-firefox/manifest.json`. Firefox removes a temporary
add-on when it quits.

`firefox.mjs` makes this build from the Chromium one. It writes a Manifest V2
manifest and adds `firefoxChrome.js`, which gives the scripts the `chrome`
object they use. Firefox does not give extensions its debugger, so
`src/worker/scripted.ts`, `scriptedActions.ts`, `captureTab.ts` and
`pageStyles.ts` do in the page what the debugger does in Chromium.

## Pick elements

Press **Pick** in the side panel, or `Alt+Shift+P` on the page, to start
picking. A highlight follows the pointer and shows the element's tag, its id
or first class, and its size.

- Click an element, or press Enter, to pick it. The page does not receive
  the click, and picking stays on for the next pick.
- Drag to pick a rectangular region.
- Press Arrow Up to highlight the parent element, and Arrow Down to return
  to the child.
- Press Escape, or click **Pick** again, to end picking.

A bar at the bottom of the page lists these keys while picking is on.

The panel shows the selector of the last pick. The **Pick** button works on
pages served from this computer (`localhost` and `127.0.0.1`). On any other
page, start picking with the shortcut. Hold **Cmd** (macOS) or **Ctrl**
(Windows/Linux) while clicking — or press **C** while hovering — to copy an
element's Markdown context (selector, component/source, styles, and HTML)
directly to the clipboard for any chat or agent. You can change the shortcut at
`chrome://extensions/shortcuts`.

## Share a tab with a session

Open a session in the side panel and press the **Share** button on the
page you are developing. The panel names the session and what its agent
can read: the tab's console messages, network requests, storage,
elements, styles and screenshots. The agent reads them with
`pinrail browser`. The button shares with actions by default, which lets
the agent click, type, press keys, select options, upload files, drag
elements, answer dialogs, open pages and run JavaScript in the tab. Its
menu also offers **Share read only** and **Share for full debugging**,
which adds full capture. The button then offers the way you last shared
each site. When actions are allowed on a site that looks like a
production site, the panel shows a warning.

- **Share and reload** reloads the page, because the browser reports only
  the requests made after sharing starts. Console messages logged before
  sharing are captured, with their objects shown by type only.
- Sharing reads the tab through the browser's debugger, which the
  extension is granted when it is installed. While a tab is shared, the
  browser shows a bar that says the extension is debugging it.
- The values of the `Cookie`, `Set-Cookie`, `Authorization` and
  `Proxy-Authorization` headers, as well as cookie values and token-like
  entries in `localStorage` and `sessionStorage`, are replaced with
  `[redacted]` before they leave the browser. Clear **Hide cookie and
  authorization headers** on a shared tab to show them to the session's
  agent. Request and response bodies are not changed.
- What the agent reads can be sent to the provider of its model.
- The panel lists each command the agent runs on the tab. The agent
  learns about the tab with your next prompt or message.
- While **Follow agent** is on (the default), the extension briefly
  outlines each element the agent inspects or acts on with a label and
  scrolls off-screen elements into view. Toggle it or **Attach screenshot
  with picks** from the **Settings** menu in the side panel's header.

A tab can be shared with several sessions. Pressing **Share** in
another session's panel adds that session, and the sessions that already
have the tab keep it. Each session has its own options, and its panel
lists only the commands of its own agent. Full capture is on while any of
the tab's sessions has it on.

**Stop sharing**, in the panel or in the session's header in the Pinrail
app, stops sharing the tab with that session only. Sharing ends for all
the tab's sessions when you close the tab or dismiss the browser's
debugging bar. When a shared tab moves to another site, sharing pauses
until you share that site, and then continues with the session that shared
it. On a site you shared before, **Share** shares it at once,
without asking again.

Pinrail keeps the last 2,000 console messages and 1,000 requests of each
shared tab in memory, and at most four tabs for each session. It discards
them when sharing ends and when the app quits.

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

```sh
mise run test:firefox
```

This builds the extension for Firefox and tests it in the Firefox installed on
this computer (`e2e/firefox/`). Set `FIREFOX_BIN` to use another one.

## Release it

The extension is released with the app and carries the app's version.
`scripts/set-version.mjs` sets it in `public/manifest.json` and
`package.json`; a prerelease's full name goes in the manifest's
`version_name`, since Chrome takes only numbers as the version. The release
workflow builds the extension and attaches `pinrail-extension-<version>.zip`,
`pinrail-extension-firefox-<version>.zip` and
`pinrail-extension-firefox-<version>-source.zip` to the draft release.

To publish a release to the Chrome Web Store, upload that zip in the
developer dashboard. The first upload gives the store's public key for the
extension: put it in `public/manifest.json` as `key`, in place of the
development key, so that unpacked builds keep the store's extension id.

To publish a release on addons.mozilla.org, upload the Firefox zip in the
developer hub. Answer that the source code is needed, upload the source zip,
and refer the reviewers to "Build it for Firefox" in this file.
