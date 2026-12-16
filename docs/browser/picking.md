---
title: Pick elements & check changes
description: "Pick elements on the page to send selectors, screenshots, styles and framework source files to your agent, then compare before and after."
---

Picking lets you show an agent the exact element or region on the page you want changed, without copying selectors, digging up file paths or taking screenshots by hand. Picking works on any page — the tab does not need to be shared first.

![Picking section.revenue-chart on localhost:3000: Pinrail detects React, points Claude Code to src/components/RevenueChart.tsx, and the chart updates live.](video:browser-pick "Pick an element on the page and let your agent jump straight to its component file.")

## Picking elements on the page

:::steps
1. Click **Pick** in the side panel, or press <kbd>⌥⇧P</kbd> (`Alt+Shift+P` on Windows and Linux) on the page.
2. Click an element, press <kbd>Enter</kbd> to pick the highlighted one, or drag across a region. Picking stays on so you can pick several elements in a row.
3. Use <kbd>↑</kbd> to select the element's parent and <kbd>↓</kbd> to step back down. Press <kbd>Esc</kbd> or click **Pick** again when you are done.
4. Each pick appears as a numbered pill in the message box. Write around the pills what to change and send the message.
:::

![Hovering over section.revenue-chart on localhost:3000 with the element picker active: the box shows the selector and pixel size, the bar at the bottom lists the keys, and Pick 1 appears in the side panel's message box.](screenshot:browser-pick-overlay "Hover any element to inspect its selector and size, or step to its parent and children with arrow keys.")
![Sending Pick 1 to Claude Code: the message carries the pick tag and Claude Code runs pinrail browser picks to open src/components/RevenueChart.tsx directly.](screenshot:browser-pick-source "The agent reads the pick with pinrail browser picks and opens the component's source file.")

### Picking shortcuts

| Keys | Action |
|---|---|
| <kbd>⌥⇧P</kbd> | Start picking on the active tab (`Alt+Shift+P` on Windows and Linux) |
| <kbd>Enter</kbd> | Pick the highlighted element |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Move to the parent or child element |
| <kbd>⌘</kbd>-click or <kbd>C</kbd> | Copy the element's Markdown context to the clipboard (`Ctrl`-click on Windows and Linux) |
| <kbd>Esc</kbd> | Stop picking |

:::tip[Copy any element as Markdown]
Hold <kbd>⌘</kbd> (macOS) or <kbd>Ctrl</kbd> (Windows and Linux) while clicking — or press <kbd>C</kbd> while hovering — to copy the element's selector, component and source file, computed styles and HTML as Markdown. You can paste it into any agent or chat, even outside Pinrail.
:::

## Framework component and source mapping

When you send picks, the agent receives your message, the page's URL, each pick's CSS selector and comment, and an annotated screenshot of the page with every pick outlined and numbered. The agent reads each pick's full details — HTML, computed styles, per-element screenshot, and component source — with `pinrail browser picks`.

In development builds of supported frameworks, Pinrail automatically resolves the component or template that rendered the element:

| Framework | What Pinrail resolves | Development setup |
|---|---|---|
| **React**, **Preact**, **Vue**, **Svelte**, **Angular**, **Qwik**, **Astro**, **Rails** | Component or template and source file | Automatic in development builds |
| **Phoenix LiveView** | Component, source file and calling template line | Turn on `debug_heex_annotations` in dev config |
| **SolidJS** | Component and source file | Enable `solid-devtools` locator with `jsxLocation` |
| **Lit**, custom elements, **Laravel Livewire** | Component name | Automatic (no source file) |

Pinrail also reads `data-source` attributes when present. On a shared tab, agents can resolve any element's source without a pick first using `pinrail browser source <selector>` (add `--debugger` for plain HTML and script event listeners).

Chrome allows the extension to capture a tab after you trigger the picking shortcut on it, or once you grant tab capture permission. If a batch of picks is sent without a screenshot, the side panel offers **Allow screenshots**. To send picks without screenshots, open the **Settings** menu in the side panel's header and turn off **Attach screenshot with picks**.

## Picking hidden elements in DevTools

The extension adds a **Pinrail** pane to Chrome DevTools' **Elements** panel. It shows the element currently selected in the DOM tree with its dimensions and component, and an **Add to picks** button that adds it to your next message. Use this for elements that are hard to click on the page, such as hover menus, tooltips or collapsed regions.

## Checking changes before and after

After you send picks, their numbered outlines stay on the page over their elements, including across page reloads. Click the **Clear markers** button in the side panel's header (shown while the page has markers) to remove them.

Open the **Picks** tab of a session to see every pick sent from the current page. Picks from other pages are folded under each page's title, with **Open page** to jump back to that tab. Clicking a pick's pill in the thread opens it directly in the **Picks** tab.

Once the agent has made its change, click **Check again**. Pinrail re-captures each picked element and compares it against the snapshot from when you sent it, marking it **Changed**, **Same** or **Gone**. A pill in the thread whose element changed shows an orange dot, and hovering it previews both pictures. The check also runs automatically when you open the **Picks** tab, at most once a minute.

![The Picks tab in Chrome's side panel after clicking Check again: Pick 1 is marked Changed with before and after element thumbnails and Reply, Copy and Show on page actions.](screenshot:browser-panel-picks "Check again compares each picked element before and after the agent's edit.")

Each sent pick has three actions:

- **Reply** starts a message about that pick with its pill pre-filled. Pick numbers count across the whole session, so the agent always knows which pick you mean.
- **Copy** copies the pick's Markdown context to your clipboard.
- **Show on page** scrolls the page to the element and highlights it.

## Next

- [Record & replay](/docs/browser/recording/): show multi-step workflows or replay what happened right before a bug.
- [Share tabs & inspect pages](/docs/browser/inspecting/): let your agent inspect live DOM, styles, console logs and network traffic on its own.
