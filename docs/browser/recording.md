---
title: Record & replay
description: "Record multi-step browser workflows for bug reports and end-to-end tests, or keep a rolling five-minute replay buffer to trace unexpected errors."
---

When a bug takes several clicks to trigger — or happens before you expect it — typing out every step slows you down and leaves out what the page actually looked like. Pinrail gives you two ways to hand your actions directly to an agent: deliberate workflow recording and a rolling five-minute replay buffer.

![Triggering a 500 error on Export CSV and asking Claude Code what happened: pinrail browser replay recounts the exact input and click and pinpoints src/server/export.ts:25.](video:browser-replay "Ask what happened after an error — action replay hands your agent the exact clicks, inputs and failed request.")

## Two ways to capture what you do

| Mode | How you turn it on | Needs a shared tab? | Agent command | Best for |
|---|---|---|---|---|
| **Record a workflow** | Click **Record** in the side panel header, act on the page, click **Stop** | No (adds console & network errors if shared) | `pinrail browser recording` | Reproducing a known flow, repeating a task, generating Playwright or E2E tests |
| **Five-minute action replay** | Toggle **Record what happens** on a shared tab | Yes | `pinrail browser replay` | Unexpected bugs you just hit and do not want to reproduce by hand |

## Record a workflow

Use **Record** when you want to walk an agent through a specific sequence of steps.

:::steps
1. Click **Record** beside **Pick** in the side panel's header. The first recording on a site asks Chrome for access to it; the tab does not need to be shared.
2. Walk through the workflow on the page. Pinrail captures every click, typed value, key press and page change, with a screenshot after each step — plus a screenshot from just before each click on a link or button so the agent sees what you clicked.
3. Click **Stop**, or press <kbd>Esc</kbd> on the page. The recording status bar at the bottom of the page is left out of every screenshot.
4. The recording appears in the message box as a pill. Write around it what the agent should do and send.
:::

A few ways to use a recorded flow:

> Fix the error that happens at the end of this flow.

> Do the same update for every row in the table that still shows Pending.

> This transition felt slow — find what is blocking it.

> Turn this recording into a Playwright test that fails until the bug is fixed.

The agent reads the recording with `pinrail browser recording`. When the tab is also shared with the session, console errors and failed requests from that time window are interleaved between your steps.

:::tip[Generating end-to-end tests from recordings]
When you ask an agent to write a test from a recording, Pinrail's skill guides it to locate elements by accessible role and label (such as `getByRole("button", { name: "Save" })`) rather than brittle CSS selectors, substitute test values for redacted private fields, and verify the test fails before fixing the bug.
:::

## Five-minute action replay

Turn on **Record what happens** (the camera toggle in the shared-tab bar) while developing or testing. A red dot beside the site name shows that the tab is recording.

Chrome keeps your clicks, typed inputs, key presses and page transitions — with before/after screenshots — for the last five minutes locally in the browser. When something breaks, you do not have to reproduce it or copy anything from DevTools. Just ask your agent:

> Export CSV just failed with a 500 error — check what happened.

The agent runs `pinrail browser replay`, which reads the two minutes before your message by default (or a custom window such as `--last 3m`), interleaved with the console errors and failed network requests from the same window. It works even if you have already navigated to another page.

![Chrome showing a 500 error on Export invoices beside Claude Code's terminal, where pinrail browser replay traced typing 2026-Q4 and clicking Export CSV straight to src/server/export.ts:25.](screenshot:browser-replay-result "Action replay connects what you typed and clicked to the exact failing request and server line.")

:::note[Sensitive fields stay redacted]
In both workflow recordings and five-minute replay, Pinrail never stores what you type in a password, email or payment field — only the number of characters typed. The replay buffer stays inside the browser until an agent reads it, and turning **Record what happens** off discards everything recorded immediately.
:::

## Next

- [Share tabs & inspect pages](/docs/browser/inspecting/): learn about sharing modes, full capture and live inspection commands.
- [Automate & open tabs](/docs/browser/automation/): let agents replay steps themselves with `pinrail browser click`, `type` and `eval`.
