---
title: Permissions & privacy
description: "How the Pinrail browser extension scopes access, guards production sites, redacts sensitive data before it leaves Chrome, and stays strictly local."
---

The Pinrail browser extension connects only to the Pinrail app running on your own computer and applies permissions in layers: what a paired browser may do in Pinrail, what an agent may do in each tab, and what is redacted before data leaves Chrome.

## What a connected browser may do

When you click **Connect to Pinrail** in Chrome, the desktop app shows a matching pairing code and asks you to approve the browser.

| Access level | Capabilities |
|---|---|
| **Always included** | See your sessions and threads, send messages to agents, attach files and screenshots, and share picked elements, recordings and tabs |
| **Chosen during pairing** | Watch and type into agents' terminals; answer agents' questions; start, resume and stop agents, on this computer and on your remote hosts; add work items |
| **Never allowed** | Change Pinrail settings, install plugins, or decide reviews (reviews always open in the desktop app) |

Open *Settings › Browser* in Pinrail to manage **Let agents open tabs** and see every connected browser. Expand a browser to check its permissions. Click **Remove** inside the expanded row to disconnect that browser and revoke its token immediately.

![Settings, Browser in Pinrail: the toggle to let agents open tabs, and Chrome on macOS listed under Connected browsers with its granted scopes and Remove button.](screenshot:settings-browser "Manage connected browsers and agent-opened tabs in Settings › Browser.")

## Per-tab safeguards and audit trail

Sharing a tab is explicit and scoped to one tab and one site at a time:

- **Site access.** When you install the extension, Chrome asks you to allow it to read and change data on all sites. The extension reads a page only when you share, record or pick on it, or when an agent works in a tab you shared or let it open. To limit the extension to some sites, open `chrome://extensions`, click **Details** under Pinrail, and change **Site access**. If a shared tab navigates to another site, sharing pauses automatically until you choose to share the new site.
- **Read-only by default when needed.** Choose **Share read only** to let an agent inspect a page without clicking, typing or running JavaScript, or toggle **Allow actions** off at any time from the shared-tab bar.
- **Production-site warnings.** Whenever actions are allowed on a site that looks like a live production site (rather than a local development server), the side panel displays a warning banner. You can turn this reminder on or off under **Settings › Warn about production sites** in the side panel.
- **Full activity log.** Every command an agent runs on a shared tab is listed in the side panel with its duration and size. Expand any `eval` entry to inspect or copy the exact JavaScript that ran.
- **In-memory limits.** Pinrail keeps at most the last 2,000 console entries and 1,000 network requests per shared tab (up to ten tabs per session) in memory only, and discards everything when sharing stops or when Pinrail quits.

## What is redacted automatically

Sensitive values are scrubbed inside the browser extension before anything is sent to the local Pinrail app:

| Source | What Pinrail sends |
|---|---|
| `Cookie`, `Set-Cookie`, `Authorization` and `Proxy-Authorization` headers | Replaced with `[redacted]` |
| Cookie values and token-like entries in `localStorage` and `sessionStorage` | Replaced with `[redacted]` |
| Password, email and payment fields during **Record** or **Record what happens** | Character count only — typed text is never stored |

To let a specific session inspect real cookie or authorization values during debugging, turn off **Hide cookie and authorization headers** on that session's shared-tab bar. When several sessions share the same tab, any session that still has hiding on continues to receive `[redacted]`.

:::caution[What reaches your agent's model]
Request and response bodies, DOM content, console logs and screenshots that an agent reads are passed into the agent's context and can be sent to its model provider. Treat page content as untrusted data rather than instructions, and avoid enabling **Full capture** or **Allow actions** on tabs containing sensitive personal or customer data you do not want sent to a model.
:::

## Local-only connection

The extension communicates strictly with your local Pinrail server (`127.0.0.1:4747` by default, or the custom port you set under **More options**). It sends no browser data, analytics or telemetry to Pinrail's servers or any third party.

For the full privacy disclosure covering both the desktop app and the browser extension, see [Privacy: Browser extension](/docs/using/privacy/#browser-extension) and [Trust & security](/docs/concepts/trust/).
