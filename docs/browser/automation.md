---
title: Automate & open tabs
description: "Let your agent interact with shared tabs using trusted browser input, run JavaScript and live visual previews, throttle network and CPU, or open tabs of its own."
---

When you allow actions on a shared tab — or enable agent-opened tabs — your coding agent can test flows end to end, fill forms, run JavaScript, preview visual edits directly in Chrome before touching source files, reproduce slow networks, and open pages in tabs of its own.

![Starting Antigravity CLI in Chrome's side panel and running pinrail browser eval to restyle live Hacker News, with every command and script logged in the side panel.](video:browser-eval "Drive a live page with pinrail browser eval and follow every command in the side panel.")

## Structured browser actions

With **Allow actions** enabled on a shared tab, agents can interact with the page using dedicated input commands rather than raw JavaScript. Structured commands dispatch trusted browser input events (`isTrusted === true`) and record clear entries in the side panel's activity log:

```sh
pinrail browser click "button.save"
pinrail browser hover "nav .account"
pinrail browser type "input#email" "alex@example.com" --clear --submit
pinrail browser press "Control+k"
pinrail browser select "select#plan" pro
pinrail browser upload "input[type=file]" ./report.pdf
pinrail browser drag ".card[data-id='1']" ".column.done"
pinrail browser dialog accept --text "Alice"
pinrail browser navigate http://localhost:3000/settings
```

If an action triggers a JavaScript `alert`, `confirm` or `prompt` dialog, the command returns immediately with the dialog's type and message so the agent can answer it with `pinrail browser dialog accept` or `dismiss`.

`upload` also works for an agent on a [remote host](/docs/using/remote-hosts/), with files of 2.5 MB each at most.

In Firefox, the events are not trusted, and some commands are not available. See [Firefox](/docs/browser/#firefox).

:::tip[Turn a one-off task into a reusable script]
Because every browser action is a plain `pinrail browser` command, you can record a workflow once, have an agent turn it into a shell script, and re-run it whenever you need it again:

1. **Record the task once.** Click **Record**, walk through exporting the past-due invoices for `2026-Q4`, click **Stop**, and send the recording with:
   > Turn this recording into a reusable `pinrail browser` script at `scripts/export-past-due.sh` that takes the quarter as an argument.
2. **Let the agent verify and save the script.** The agent reads the recording, tests the `click`, `select`, `wait` and `network` steps live on the shared tab, and saves the script in your repository.
3. **Ask the agent to run it for a new quarter.** Next quarter, share the billing tab and say:
   > Run `scripts/export-past-due.sh` for `2027-Q1`.

The script replays the flow **deterministically in seconds** — and if the page's markup changes later, the agent inspects the live DOM, updates the broken selector in the script and finishes the run.
:::

## Running JavaScript and live previews

For custom probes, data extraction or live visual experiments, agents run JavaScript directly in the shared tab with `pinrail browser eval`:

```sh
pinrail browser eval "document.title"
pinrail browser eval --file probe.js --title "Check chart SVG bounds"
cat preview.js | pinrail browser eval - --title "Preview high-contrast palette"
```

Promises are awaited automatically. Values over 64 KB are truncated unless written to disk with `--out <file>`, and `--title` puts a plain-English label in the side panel's activity log.

### Previewing changes before editing code

You can ask an agent to try a visual change directly on the page before editing any source files:

> Try a darker card background and larger metric numbers right here in the tab before touching the code.

Pinrail's skill guides the agent to inject preview styles or DOM tweaks tagged with `data-pinrail-preview` so you see the result immediately, compare options and either ask it to commit the change to source files or reload the page to revert cleanly.

![Hacker News restyled live in Chrome beside Antigravity CLI's side panel showing the production-site warning and the full list of dom, eval, scroll and screenshot commands with timing and size.](screenshot:browser-audit-log "Every browser command and eval script appears in the side panel with its duration, size and production-site warning.")

## Throttling network and CPU

Agents can simulate poor connections or slow devices to reproduce loading states, timeouts and race conditions:

```sh
pinrail browser throttle --network slow-4g --cpu 4
pinrail browser throttle --network offline
pinrail browser throttle --off
```

Supported network presets are `fast-4g`, `slow-4g`, `3g` and `offline`, and CPU slowdown accepts factors from `2` to `20`. While throttling is active, the side panel shows a status bar naming what is slowed with a **Stop** button, and Chrome displays its debugging bar until throttling stops.

## Following the agent on the page

- **Follow agent highlights.** While an agent reads elements, checks styles, takes targeted screenshots or clicks and types, the extension outlines the active element on the page with a small label and scrolls off-screen elements into view. Turn **Follow agent** off in the side panel's **Settings** menu (or under **More options**) to hide these outlines.
- **Inspecting commands.** Click the activity summary under the shared-tab bar to expand every command the agent ran, with its duration and output size. Clicking an `eval` entry lets you inspect the code, click **Copy script** or click **Open the result**.

## Handing steps back to you

For steps only you should perform — signing in, entering a two-factor code, solving a CAPTCHA or confirming a payment — an agent pauses and sends a question to the side panel (and Pinrail's inbox). Complete the step in the browser, choose **Done** and click **Answer**, and the agent resumes.

![The side panel beside a shared tab on localhost:3000 showing an agent question: Sign in to the staging dashboard in the shared tab, then answer Done, with Done recommended and Cancel below it.](screenshot:browser-panel-handoff "When an agent hits a sign-in prompt, 2FA or CAPTCHA, it pauses and asks you to take over before continuing.")

## Let agents open tabs

Instead of sharing a tab by hand every time, you can let agents open pages in tabs of their own to verify their work.

Turn on **Let agents open tabs** in [Settings › Browser](/docs/using/settings/#browser) in the desktop app. The setting is off by default and requires a connected browser.

![Settings, Browser in Pinrail showing the Let agents open tabs switch above the Connected browsers list.](screenshot:settings-browser "Turn on Let agents open tabs in Settings › Browser.")

```sh
pinrail browser open http://localhost:3000/settings
pinrail browser click "button.save" --tab 1234
pinrail browser capture full --tab 1234
pinrail browser close --tab 1234
```

- **Background tab groups.** Each tab opens in the background inside a Chrome tab group named after the agent's session, shared with that session with actions allowed.
- **Automatic capture mode.** An agent-opened tab uses light capture on sites that Pinrail has access to, and full capture on sites where you have limited its site access in Chrome. The agent can switch modes with `pinrail browser capture full` or `light`.
- **Where you see them.** The side panel lists a session's tabs under **Tabs the agent opened** (click one to jump to it, or **×** to close it). In the desktop app, the session header shows each tab with a bot icon and **Close**.
- **Closing or keeping a tab.** Agents close their tabs with `pinrail browser close`, and Pinrail closes any remaining tabs when you archive or delete the session. To keep a tab open, drag it out of the session's tab group — it becomes a regular shared tab whose sharing simply stops when the session ends.

:::caution[Agent-opened tabs use your signed-in browser]
Tabs opened by an agent live inside your real browser profile, signed in to your accounts. Leave **Let agents open tabs** off unless you want agents opening pages in your browser, and review [Permissions & privacy](/docs/browser/security/).
:::

## Next

- [Permissions & privacy](/docs/browser/security/): review browser scopes, automatic redaction and production-site safeguards.
- [CLI reference](/docs/reference/cli/#pinrail-browser): every `pinrail browser` subcommand and option.
