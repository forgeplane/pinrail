---
title: Share tabs & inspect pages
description: "Share a live browser tab with your agent so it can inspect console logs, network requests, WebSocket frames, storage, DOM, styles and responsive screenshots."
---

Share the tab you are developing with a session, and its agent reads console messages, network requests, WebSocket frames, storage, DOM trees, computed styles, framework component sources and screenshots directly with `pinrail browser` — without asking you to copy anything from DevTools and without installing Playwright MCP or Chrome DevTools MCP.

## Sharing a tab

:::steps
1. Open the session in the side panel beside the tab you want to share.
2. Click **Share with actions** (the default), or open the menu beside it to choose **Share read only** or **Share for full debugging**. Next time, the button remembers the mode you last used on that site.
3. Click **Share and reload** (or **Share without reloading** to preserve the current page state). If you have limited Pinrail's site access in Chrome, Chrome asks you to allow access to the site the first time you share it. Reloading lets the extension capture console logs and requests from page load.
:::

Once shared, the tab bar shows the site name, any detected framework badge, four quick toggle icons (**Hide cookie and authorization headers**, **Allow actions**, **Full capture** and **Record what happens**), **Stop sharing**, and an expandable summary of every command the agent runs on the tab.

![The shared-tab bar in Chrome's side panel showing localhost:3000 shared with the React badge, four quick option toggles, and an expanded activity log of DOM, style, console and network commands.](screenshot:browser-panel-shared "A shared tab in the side panel: quick toggles on the bar and a live log of every command the agent ran.")

### Sharing modes and capture levels

| Mode | Capture level | Agent may act? | What the agent can read |
|---|---|---|---|
| **Share read only** | Light capture | No | Page console messages, uncaught errors, network request list, storage (excluding `HttpOnly` cookies), DOM, styles, component sources and screenshots |
| **Share with actions** | Light capture | Yes | Everything above, plus clicking, typing, navigating, throttling and running JavaScript |
| **Share for full debugging** | Full capture | Yes | Everything above, plus browser-logged errors (such as blocked resources), request and response bodies, WebSocket frames and `HttpOnly` cookies |

In **light capture**, the extension reads console messages and network requests through site access and attaches Chrome's debugger only briefly for DOM, style, screenshot or reload commands. In **full capture**, Chrome keeps the debugger attached continuously and shows its debugging banner across tabs while it is on. You can switch **Allow actions** and **Full capture** at any time from the icon toggles on the shared-tab bar.

Full capture is not available in [Firefox](/docs/browser/#firefox).

### Multiple sessions, site changes and stopping

- **Share one tab with several sessions.** Open another session beside the tab and click **Share**. The tab is added to that session while existing sessions keep it, and each session keeps its own permissions and activity log. Full capture stays active while any of the tab's sessions has it on.
- **Navigating to another site.** When a shared tab moves to another site, sharing pauses for all of its sessions until you share the new site. Sharing the new site from a session's panel connects it to that session only; sites you shared before reconnect in one click.
- **Stopping.** Click **Stop sharing** in the side panel (or in the session header of the Pinrail app) to stop sharing with that session alone. Closing the tab — or dismissing Chrome's debugging banner during full capture — ends sharing for every session.

Pinrail keeps the last 2,000 console messages and 1,000 network requests for each shared tab in memory (up to ten tabs per session) and discards them when sharing stops or when Pinrail quits.

:::note[Starting from the terminal vs. the side panel]
A message sent from the side panel beside a shared tab always tells the agent which tab it refers to. Prompts typed in the agent's terminal do so automatically for agents whose prompt hook supports turn context: **Claude Code**, **Codex**, **Antigravity CLI** and **Pi**. With **Copilot CLI**, **Cursor**, **Grok CLI** and **OpenCode**, send your first message about the tab from the side panel — or let the agent list shared tabs with `pinrail browser tabs`.
:::

## What your agent can inspect

Your agent learns about the shared tab automatically on your next message and uses `pinrail browser` commands directly from its terminal. Listings end with a cursor (such as `--since c_1042`) so the agent reads only what is new on follow-up calls.

### Console, errors and reloads

```sh
pinrail browser console --level error,warn
pinrail browser console --since c_1042
pinrail browser console --wait-for "server ready" --timeout 30
pinrail browser reload --wait
```

`reload --wait` reloads the page (add `--hard` to bypass cache) and prints every error logged and every request that failed during the load — handy for verifying a fix in one command. Noise from other Chrome extensions is filtered out by default (`--extensions` includes it).

### Network requests and WebSockets

```sh
pinrail browser network --failed
pinrail browser network --grep /api/ --method POST
pinrail browser request r_12 --headers --body
pinrail browser frames r_21
```

`request --body` prints request and response bodies and `frames` prints the last 200 WebSocket messages sent and received (up to 4 KB per message). Both require **Full capture**.

### DOM, styles and component sources

```sh
pinrail browser dom "form.settings" --depth 3
pinrail browser dom nav --a11y
pinrail browser dom main --html --out page.html
pinrail browser styles "button.save" --property color,display
pinrail browser source "button.save" --debugger
```

`dom` supports an accessibility tree view (`--a11y`) and saving full HTML to a file (`--out`) for large pages. `source` resolves the framework component and source file of any selector without requiring a pick first; with `--debugger` (or in full capture), it also locates plain-HTML event listener files and lines.

### Accessibility checks

```sh
pinrail browser a11y
pinrail browser a11y "form.settings"
```

`a11y` checks the page with [axe-core](https://github.com/dequelabs/axe-core), or one element and everything inside it. It reports problems such as low contrast, missing labels, wrong roles and focus order. Each problem comes with its WCAG criterion, the elements that have it and how to fix them. Pick an element and ask your agent to check its accessibility, for example "Check this form's accessibility and fix the problems". The check works on read-only tabs and does not cover the content of frames.

### Storage

```sh
pinrail browser storage
pinrail browser storage --kind cookies,local,session,indexeddb --grep auth
```

Lists cookies, `localStorage`, `sessionStorage` and IndexedDB object store record counts. Cookie values and token-like entries are replaced with `[redacted]` while **Hide cookie and authorization headers** is on.

### Responsive screenshots, waiting and scrolling

```sh
pinrail browser screenshot --out shots/ --width phone,tablet,desktop --scheme light,dark
pinrail browser dom main --width phone
pinrail browser styles ".grid" --property grid-template-columns --width tablet
pinrail browser wait --text "Saved" --timeout 15
pinrail browser scroll --to bottom
```

- **Multi-viewport and dark-mode checks:** `screenshot --width` and `--scheme` capture every combination into the folder `--out` names, then restore the tab to its original size and colour scheme. `dom` and `styles` also accept `--width` (`phone`, `tablet`, `desktop`, or pixels).
- **Read-only waiting and scrolling:** `wait` (for a selector, text, `--visible` or `--gone`) and `scroll` (to an element, `--by <px>`, or `--to top|bottom`) work even on read-only tabs.

See the [CLI reference](/docs/reference/cli/#pinrail-browser) for every `pinrail browser` command and option, or run `pinrail docs browser` for the agent guide.

## Next

- [Automate & open tabs](/docs/browser/automation/): let agents click, type, run JavaScript, preview live edits, throttle the network and open tabs of their own.
- [Permissions & privacy](/docs/browser/security/): review redaction rules, production-site warnings and browser scopes.
