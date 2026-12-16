---
title: The browser extension
description: "Work with your agents beside the page you are developing: see your sessions, watch an agent's terminal, pick elements on the page and send them with a screenshot, and answer questions, in Chrome's side panel."
---

The Pinrail browser extension puts your agent sessions in Chrome's side panel, beside the page you are developing. You can message an agent, watch and type into its terminal, pick elements on the page and send them to the agent with a screenshot, and answer the agent's questions, without switching to the app.

The extension works in Chrome and other Chromium browsers, such as Edge, Brave and Arc. It talks to the Pinrail app on your computer, which must be running.

## Install and connect

1. Install the extension from the [Chrome Web Store](https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp). To load an unpacked build instead, download the extension's archive from the Pinrail release, unzip it, open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose the unzipped folder.
2. Click the Pinrail icon in the toolbar. The side panel opens.
3. Click **Connect to Pinrail**. The side panel shows a code.
4. In the Pinrail app, a dialog asks to connect the browser and shows the same code. Check that the codes match, choose what the browser may do, and click **Connect**.

The browser stays connected when you restart it or the app. To disconnect it, open **Settings › Browser** in the app and click **Remove**.

### What a connected browser may do

Every connected browser can see your sessions and their threads, send messages to your agents, attach files to sessions, and send the elements you pick. In the connection dialog you also choose whether it may:

- watch and type into your agents' terminals,
- answer your agents' questions,
- start, resume and stop agents,
- add work items.

A browser can never change your settings, install plugins or decide reviews. Reviews open in the app.

If Pinrail uses another port than 4747, set it on the extension's options page.

## Sessions

The side panel lists your sessions as the app's sidebar does: those that need you first, then those that work, have finished, are idle or have stopped. The number on the Pinrail icon counts the sessions that need you.

Click a session to open it. You see its thread and a field to message the agent. When Pinrail runs the agent, you also see its terminal; use **Terminal** and **Thread** to switch between them. **Open in tab** shows the session in a browser tab, at a tab's width.

The panel remembers the session you used beside each site, such as `http://localhost:5173`, and opens it the next time you are on that site.

### The terminal

The terminal in the side panel is the agent's own terminal, as the app shows it. You watch it at first. Click it or type to take control, which sizes the terminal to the side panel. The app's window and the side panel can show the same terminal at once: one of them types, and the other watches.

A few keys never reach the terminal, because the browser keeps them: Ctrl+W, Ctrl+T, Ctrl+N and Ctrl+Tab, and Cmd+W, Cmd+T and Cmd+N on macOS.

## Pick elements

Picking lets you show the agent exactly what you mean on the page.

1. Click **Pick** in the side panel, or press **Alt+Shift+P** on the page.
2. Click an element, or press Enter to pick the highlighted one, or drag over a region. Picking stays on, so you can pick several elements in a row. A bar at the bottom of the page lists the keys. Press Arrow Up to pick the element's parent, and Arrow Down to go back. Hold **Cmd** (macOS) or **Ctrl** (Windows/Linux) while clicking — or press **C** while hovering — to copy the element's Markdown context (selector, component and source file, styles, and HTML) directly to the clipboard for pasting into any chat or agent. Press Escape or click **Pick** again to stop.
3. Each pick gets a number. In the side panel, write what to change beside each pick.
4. Open a session and send a message. The picks go with it.

The agent receives your message, the page's address, each pick with its CSS selector and your comment, and the path of a screenshot of the page with each pick outlined and numbered. When the page is a development build of React, Preact, Vue, Svelte, Angular, Qwik, Astro, Phoenix LiveView or Rails, a pick also names its component or template and its source file. LiveView needs `debug_heex_annotations` turned on in its development configuration, and SolidJS needs the `solid-devtools` locator with `jsxLocation` turned on. On a page with Lit, other custom elements or Laravel Livewire, a pick names the component without a file. The agent reads every detail of the picks, such as each element's HTML, styles and screenshot, with `pinrail browser picks`.

Chrome lets the extension capture a tab after you press the picking shortcut on it, or once you allowed it to capture tabs. If a batch of picks goes without a screenshot, the side panel offers **Allow screenshots**. To send picks without capturing a screenshot, open the **Settings** menu in the side panel's header and turn off **Attach screenshot with picks**.

### Check a pick again

After you send picks, their numbers stay on the page, over their elements, also after the page reloads. To remove them, click the **Clear markers** button in the side panel's header, which shows while the page has markers.

The **Picks** tab of a session lists the picks you sent from the page beside the side panel. The picks of other pages are folded under each page's title, with **Open page** to go to that page. Click a pick's pill in the thread to open it in the **Picks** tab.

When the agent has made a change, click **Check again**. The tab shows each element as you sent it and as it is now, and marks it **Changed**, **Same** or **Gone**. A pill in the thread whose element changed has an orange dot, and its tooltip shows both pictures. The check also runs when you open the tab, at most once a minute.

Each pick has three actions:

- **Reply** starts a message about the pick, with its pill in the message box. Pick numbers count across a session, so the agent knows which pick you mean.
- **Copy** copies the pick's context as Markdown, for any agent.
- **Show on page** scrolls the page to the element and highlights it.

### In DevTools

The extension adds a Pinrail pane to the Elements panel of DevTools. The pane shows the element selected in the Elements panel, with its size and its React component, and **Add to picks** adds it to your picks. This picks elements that are hard to click on the page, such as hidden ones. The picks go with your next message from the side panel.

## Record what you do

**Record**, beside **Pick** in the side panel's header, records your clicks, the text you type, the keys you press and the page changes in the tab beside the panel, with a screenshot after each. A click on a link or a button also gets a screenshot from just before it, which shows what you clicked. A bar at the bottom of the page shows that it is recorded, and it is left out of the screenshots. Click **Stop**, or press Escape on the page, when you are done. The recording goes into the message box as a pill, and you write around it what the agent should do with it, such as "fix this bug", "do the same for every row" or "this felt slow". The agent reads the recording with `pinrail browser recording`. When the tab is shared with the session, the agent also reads the console errors and failed requests of the time. Only the length of what you type in a password, email or payment field is kept.

The first recording on a site asks for access to it, as sharing does. The tab does not need to be shared.

## Share a tab

Share the tab you are developing with a session, and its agent reads the tab's console messages, network requests, storage, elements, styles and screenshots itself, with `pinrail browser`, instead of asking you to copy them.

1. Open the session in the side panel, beside the page.
2. Click the **Share** button. By default it shares with actions. Its menu offers the other ways to share:
   - **Share read only**: the agent reads the tab and cannot change it.
   - **Share with actions**: the agent can also act in the tab.
   - **Share for full debugging**: actions, and full capture.

   The panel names the session and what its agent can do. Next time, the button offers the way you last shared the site.

3. Click **Share and reload**. The first time you share a site, Chrome asks you to give Pinrail access to it. The page then reloads, because the extension reads only the messages and requests that come after sharing starts.

The extension reads the page's console messages, uncaught errors and network requests through its access to the site. For the elements, the styles, a screenshot or a reload, it attaches Chrome's debugger while the command runs, and Chrome shows its debugging bar for that moment.

When you start a session from the side panel, the menu under the task chooses how the session shares the tab beside the panel. It offers the same ways as the **Share** button, and **Don't share**, and starts from the way you last shared the site.

**Full capture**, under **Options and activity**, keeps the debugger attached while the tab is shared. The agent then also reads the messages that the browser itself logs, such as a failed request or a blocked resource, the bodies of requests and responses, and `HttpOnly` cookies. While full capture is on, Chrome shows a bar on every tab that says the extension is debugging the browser.

Once a tab is shared, the agent learns about it with your next prompt or message, and the side panel lists each command the agent runs on the tab. The session's header in the Pinrail app shows each shared tab with **Stop sharing**.

**Record what happens**, under **Options and activity**, keeps your clicks, the text you type, the keys you press and the page changes in the shared tab, with a screenshot after each, for the last five minutes. When something goes wrong, write "check what happened" to the agent: it reads the two minutes before your message with `pinrail browser replay`, with the console errors and failed requests in between, so you do not need to show it again. The recording stays in the browser until the agent reads it. Only the length of what you type in a password, email or payment field is kept. A red dot beside the site shows that the tab is recorded, and turning recording off discards what was recorded.

You can share one tab with several sessions. Open another session beside the tab and click the **Share** button: the tab is added to that session, and the sessions that already have it keep it. The panel notes how many other sessions the tab is shared with. Each session has its own options below, and its panel lists only the commands of its own agent. Full capture is on while any of the tab's sessions has it on.

A message you send from the side panel beside a shared tab always tells the agent which tab it comes from. A prompt you type in the agent's terminal does so only for agents whose prompt hook can add context to the turn: Claude Code, Codex, Antigravity and Pi. The hooks of Copilot CLI, Cursor, Grok and OpenCode cannot, so with these agents, send your first message about the tab from the side panel. Any agent also finds shared tabs with `pinrail browser tabs`, and learns that a share stopped the next time it runs `pinrail status`.

- **Cookies and passwords.** The values of the `Cookie`, `Set-Cookie`, `Authorization` and `Proxy-Authorization` headers, as well as cookie values and token-like entries in `localStorage` and `sessionStorage`, are replaced with `[redacted]` before they leave the browser. Clear **Hide cookie and authorization headers** to show them to the session's agent. When a tab's other sessions still hide them, Pinrail replaces the values for those sessions. Request and response bodies are sent as they are, and what the agent reads can be sent to the provider of its model.
- **Actions.** With actions allowed, which **Share with actions** and **Allow actions** in the session's panel do, the agent can click, hover over elements, type, press keys, select options, upload files, drag elements, answer browser dialogs, open pages and run JavaScript in the tab, with each action listed in the panel's activity log. It can also slow the tab's network or CPU, such as to Slow 4G or offline, to reproduce loading states and timeouts. The panel then shows what is slowed, with **Stop**, and Chrome shows its debugging bar until it is stopped. A site shared read only cannot be changed by the agent. When actions are allowed on a site that looks like a production site, the panel shows a warning.
- **Follow agent.** While the agent reads elements, styles, component sources, screenshots, or acts on an element, the extension outlines that element in the page with a small label and scrolls off-screen elements into view. Turn **Follow agent** off from the **Settings** menu in the side panel or on the extension's options page to hide these highlights.
- **Another site.** When a shared tab moves to another site, sharing pauses for all its sessions until you share that site. Sharing the new site from a session's panel shares it with that session only, and the tab's other sessions stop sharing it. On a site you shared before, the **Share** button shares it at once, without asking again. A tab that an agent opened goes on sharing when the agent takes it to another site, unless you also shared it with another session.

**Stop sharing** stops sharing the tab with that session only, and the tab's other sessions keep it. Sharing ends for all of them when you close the tab, and with full capture, when you dismiss Chrome's debugging bar. Pinrail keeps the last 2,000 console messages and 1,000 requests of each shared tab in memory, at most ten tabs for each session, and discards them when sharing ends and when the app quits.

## Let agents open tabs

An agent can also open a page in a tab of its own, to check its work in the browser without asking you to share a tab. Turn on **Let agents open tabs** in **Settings › Browser** in the app. The setting is off by default, and the browser must be connected.

The agent opens a tab with `pinrail browser open <url>`. The tab opens in the background, in a tab group named after the agent's session, and is shared with that session with actions allowed. The extension reads the tab with light capture when it has access to the site, and with full capture otherwise, since Chrome asks for a site's access only after a click of yours. The agent can turn full capture on and off in its own tabs with `pinrail browser capture`.

The tab is a tab of your browser, so the agent's pages are signed in to your accounts, as yours are.

- **In the side panel.** Beside a session, **Tabs the agent opened** lists the session's tabs. Click one to go to it, or click its **X** to close it.
- **In the app.** The session's header shows each of these tabs with a bot icon and **Close**, which closes the tab.
- **When they close.** The agent closes its tabs with `pinrail browser close` when it is done. They also close when you archive or delete the session. To keep a tab, drag it out of the session's tab group. It then counts as a tab you share with the session: it stays open when the session ends, and only its sharing stops.

## Questions

When an agent asks a question and the browser may answer questions, the question shows in the session's thread with its choices, the agent's recommendation and its context. Choose your answers and click **Answer**. A question you leave blank is sent as unanswered. **Open in Pinrail** opens the question in the app.
