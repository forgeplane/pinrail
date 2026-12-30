---
title: The browser extension
description: "Run your coding agents in Chrome's side panel beside the page you are developing: pick elements to source files, replay bugs, and let agents inspect and automate live tabs."
---

The Pinrail browser extension puts your coding agents in Chrome's side panel, beside the page you are developing. You can follow sessions, watch and type into an agent's terminal, pick elements on the page and send them with a screenshot, record and replay bugs, and share a tab so the agent inspects and automates it directly with `pinrail browser` — without installing an MCP server.

The extension works in Chrome and other Chromium browsers, such as Edge, Brave and Arc. It also works in [Firefox](#firefox), with some limits. It talks to the Pinrail app running on your computer.

![A 75-second walkthrough of the Pinrail Chrome extension: picking a React chart straight to its component file, replaying a 500 error on Export CSV, and restyling live Hacker News with every command logged in the side panel.](video:browser-launch "The browser extension in action: picking an element to its source file, replaying a bug, and running live JavaScript.")

## What you can do

| When you want to… | Read |
|---|---|
| Point at elements on the page, resolve framework component files and compare before and after | [Pick elements & check changes](/docs/browser/picking/) |
| Record a workflow for an agent, generate an end-to-end test, or replay the last few minutes after a bug | [Record & replay](/docs/browser/recording/) |
| Share a tab so an agent reads console logs, network requests, WebSocket frames, storage, DOM and screenshots | [Share tabs & inspect pages](/docs/browser/inspecting/) |
| Let an agent click, type, preview visual changes live, throttle the network or open tabs of its own | [Automate & open tabs](/docs/browser/automation/) |
| Review browser scopes, per-tab safeguards, redaction and what reaches an agent's model | [Permissions & privacy](/docs/browser/security/) |

## Install and connect

:::steps
1. Install the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp). To load an unpacked build instead, download the extension archive from the Pinrail release, unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the unzipped folder.
2. Click the Pinrail icon in the browser toolbar. The side panel opens.
3. Click **Connect to Pinrail**. The side panel shows a short pairing code.
4. In the Pinrail app, a dialog asks to connect the browser and shows the same code. Check that the codes match, choose what the browser may do, and click **Connect**.
:::

The browser stays connected when you restart Chrome or Pinrail. To disconnect it, open *Settings › Browser* in the app, expand the browser and click **Remove**. See [Permissions & privacy](/docs/browser/security/#what-a-connected-browser-may-do) for every permission offered during pairing.

:::note[Pinrail must be running]
The extension connects only to the Pinrail app on your own computer (`127.0.0.1:4747`). If Pinrail listens on another port, set it under **Settings › More options** in the side panel.
:::

### Firefox

The extension works in Firefox 140 and later, where Pinrail opens in the sidebar. To install it:

:::steps
1. Download `pinrail-extension-firefox-<version>.zip` from the [Pinrail release](https://github.com/forgeplane/pinrail/releases/latest) and unzip it.
2. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on…** and choose the `manifest.json` file in the unzipped folder. Firefox removes a temporary add-on when it quits, so repeat this step after you restart Firefox.
3. Click the Pinrail icon in the toolbar, and connect to Pinrail as in Chrome.
:::

Firefox does not let extensions use its debugger. An agent can still read a shared tab, take screenshots, act on the page and run JavaScript, with these differences:

| Feature | In Firefox |
|---|---|
| Full capture | Not available. Agents cannot read request and response bodies, WebSocket frames or `HttpOnly` cookies. |
| `click`, `hover`, `type`, `press`, `select`, `upload` and `drag` | Pinrail creates the events in the page. A page can tell them from your own input, because `isTrusted` is `false`, and may ignore them. `hover` does not apply `:hover` styles. |
| Dialogs such as `confirm` | You answer them yourself. |
| `upload` | The files can be 20 MB together at most. |
| `throttle` and `dom --a11y` | Not available. |
| Screenshots with `--width` or `--scheme` | Not available. |
| `styles` | Shows the file of each rule, without the line. |
| Dictation | Not available. |

## Sessions in the side panel

The side panel lists your sessions in the same order as the app's sidebar: those that need you first, followed by working, finished, idle and stopped sessions. Filter tabs at the top narrow the list to **Needs you**, **Working**, **Finished**, **Idle** or **Shared tabs**. The number on the Pinrail toolbar icon counts the sessions that need you.

![The Pinrail side panel showing connected sessions grouped by Needs you and Idle, with filter pills and Pick, Record and New session buttons.](screenshot:browser-panel-sessions "Your sessions in Chrome's side panel, with waiting sessions at the top.")

Click a session to open its thread and message box. When Pinrail runs the agent, switch between **Terminal** and **Thread** in the session's header. **Open in tab** shows the session in a browser tab, at a tab's width.

- **Per-site memory.** The panel remembers the session you used beside each site, such as `http://localhost:3000`, and opens it again the next time you visit that site.
- **Add work items.** When the browser has permission to add work items, you can capture a task straight from the side panel without switching windows.

### Starting a new session

When the browser has permission to start, resume and stop agents, click **+ New session** at the top of the sessions list to launch an agent directly from Chrome without switching to Pinrail:

:::steps
1. Choose the **Agent** (such as Claude Code, Codex, Antigravity CLI or OpenCode) and the **Folder** it should work in, or **No folder** to start a [chat](/docs/using/sessions/#start-a-chat-without-a-folder). If you have added [remote hosts](/docs/using/remote-hosts/), first choose the **Host** on which the agent runs. The menus then list the agents and folders of that host. You cannot choose a host that is not connected.
2. Write the first task in the message box. You can also click **Pick** or **Record** before starting — picked elements and recordings appear as pills in the task box and go to the agent as its first message.
3. Choose how the new session shares the tab beside the panel (**Share with actions**, **Share read only**, **Share for full debugging**, or **Don't share**), starting from how you last shared that site.
4. Press <kbd>Enter</kbd> or click the arrow button. The session starts in Pinrail, shares the tab if chosen, and opens directly in the side panel.
:::

![The New session screen in Chrome's side panel with Claude Code and northwind-billing selected, a picked element pill inside the first task, and the tab-sharing menu open showing Share read only, Share with actions, Share for full debugging and Don't share.](screenshot:browser-panel-new-session "Start an agent from Chrome with picked elements and tab sharing configured upfront.")

### The terminal

The terminal in the side panel is the agent's own terminal, synced live with the desktop app. When you open it, the side panel takes control, and the terminal takes the size of the side panel. Click the terminal in the app to size it to the app again. The app window and the side panel can show the same terminal at once — one types while the other watches.

![Chrome running Northwind Billing on localhost:3000 beside the Pinrail side panel showing Claude Code's live terminal after updating the revenue chart.](screenshot:browser-workspace "A live agent terminal in Chrome's side panel beside the app you are building.")

A few shortcuts never reach the terminal because the browser keeps them: <kbd>Ctrl+W</kbd>, <kbd>Ctrl+T</kbd>, <kbd>Ctrl+N</kbd> and <kbd>Ctrl+Tab</kbd>, and <kbd>⌘W</kbd>, <kbd>⌘T</kbd> and <kbd>⌘N</kbd> on macOS.

## Answering questions

When an agent asks a question and the browser has permission to answer questions, the question appears in the session's thread with its choices, the agent's recommendation and its context. Choose your answers and click **Answer**; any question left blank is sent as unanswered. **Open in Pinrail** opens the question in the desktop app.

![A session thread in Chrome's side panel showing a waiting question with a recommended choice, a yes-or-no follow-up, and the Share with actions bar for localhost:3000.](screenshot:browser-panel-question "Answer an agent's questions directly from the side panel.")

Reviews always open in the desktop app — a connected browser can never decide reviews, change settings or install plugins.

## Next

- [Pick elements & check changes](/docs/browser/picking/): point at elements on the page and jump straight to their component files.
- [Record & replay](/docs/browser/recording/): record workflows or replay the last few minutes after a bug.
- [Share tabs & inspect pages](/docs/browser/inspecting/): let your agent inspect console logs, network requests, DOM and screenshots directly.
