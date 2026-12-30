# Pinrail

[Website](https://pinrail.dev) · [Download](https://pinrail.dev/download/) ·
[Browser extension](https://pinrail.dev/browser/) ·
[Documentation](https://pinrail.dev/docs/) ·
[Plugins](https://pinrail.dev/plugins/) · [Blog](https://pinrail.dev/blog/)

Pinrail is a local desktop app for running coding agents in one place and
reviewing what they make. Run Claude Code, Codex, Antigravity CLI, OpenCode,
Copilot CLI, Cursor, Grok CLI and Pi in crash-proof Ghostty terminals,
collect their questions and structured reviews in one inbox, and track shared
work items.

A companion [Chrome extension](https://pinrail.dev/browser/) brings your
agents into Chrome's side panel beside the page you are building — pick
elements straight to source files, record and replay bugs, and let agents
inspect and automate live tabs without an MCP server.

Free, open source, and local-first on macOS, Linux and Windows.

![A Claude Code session in Pinrail's split view: the agent's question and a waiting review above its terminal, with the session's work items, stages and details beside it](.github/assets/session.png)

### Install

On **macOS and Linux**, install the desktop app and the `pinrail` CLI in one
command:

```sh
curl -fsSL https://pinrail.dev/install.sh | sh
```

Or download an installer for **macOS, Linux or Windows** from
[pinrail.dev/download](https://pinrail.dev/download/)
([latest release](https://github.com/forgeplane/pinrail/releases/latest)), and
add the companion extension from the
[Chrome Web Store](https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp).

Pinrail also works with any agent that can run a shell command (including
skill installs for Amp, Augment CLI, Cline, Goose, Hermes Agent and Kiro CLI).

## Work with your agents inside Chrome

Run your coding agent beside the web app you are building, synced live with
Pinrail — **no Playwright MCP or Chrome DevTools MCP server needed**.

![Chrome running a web app on localhost:3000 beside the Pinrail side panel showing Claude Code's live terminal after updating a picked React chart](.github/assets/browser-extension.png)

- **Real agent CLI in the side panel.** Follow sessions, watch and type into an
  agent's terminal, start new sessions with tab sharing configured upfront, and
  answer agent questions without leaving Chrome. Works in Chrome, Brave, Arc
  and Edge.
- **Pick elements straight to source files.** Click **Pick** (`Alt+Shift+P`) to
  send selectors, annotated screenshots, computed styles and component source
  paths across 12 frameworks (React, Vue, Svelte, Angular, SolidJS, Astro,
  Preact, Qwik, Phoenix LiveView, Rails, Lit and Livewire), then click
  **Check again** to compare before and after.
- **Record workflows and 5-minute action replay.** Record a multi-step flow to
  reproduce a bug, generate a Playwright test, or turn it into a reusable
  `pinrail browser` script — or leave 5-minute action replay on and ask your
  agent what just broke.
- **Inspect and automate live tabs.** Share a tab (read-only, with actions, or
  full debugging) so your agent reads console logs, network requests, WebSocket
  frames, storage, DOM, styles and responsive/dark-mode screenshots, drives
  trusted clicks and inputs, previews CSS edits live, throttles network and
  CPU, or opens tabs of its own with `pinrail browser`.

See [Pinrail for Chrome](https://pinrail.dev/browser/) (with demos), the
[Chrome Web Store](https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp),
and the [browser extension docs](https://pinrail.dev/docs/browser/).

## Run your agents

Start an agent from Pinrail, watch its terminal and type into it, send it
messages, and stop and resume it. An agent keeps running when you quit the
app, unless you choose to stop it.

Each agent runs in a terminal inside Pinrail, drawn by
[libghostty](https://ghostty.org), the engine behind the Ghostty terminal,
compiled to WebAssembly. Where libghostty cannot run, Pinrail uses xterm.js.
Your agents keep working while Pinrail updates and if the app crashes, and
`pinrail attach` opens the same agent in your own terminal.

Each session has three views. The **Terminal** view shows the agent's own
terminal. The **Summary** view shows the session's thread: the stages,
notes, questions and reviews the agent reported, without the rest of its
output. The **Split view** shows both. Pin key sessions to the top of the
sidebar, mention another session or review with `@` in a message, and inspect
or stop the running agents of each host from *Settings › Hosts*. The Sessions
page lists every session, with those that wait for you first.

![The Sessions page: sessions of Claude Code, Codex, Pi and Antigravity in several repositories, with the ones that wait on a question first](.github/assets/sessions.png)

An agent can also hand parts of its work to other agents, once you allow
it in the settings. It starts them in sessions of their own, sends them
tasks, waits for them and reads what they did, while you follow every
session in the app.

See [Sessions](https://pinrail.dev/sessions/) on the website, and
[Sessions](https://pinrail.dev/docs/using/sessions/) and
[Delegating to other agents](https://pinrail.dev/docs/using/delegation/) in
the documentation.

## Review in a view made for the work

Each kind of work has its own review view. A code review shows the diff
with the agent's findings on it, a change map draws a pull request as the
parts it touches, and a design canvas lays out the screens of a design with
your comments pinned to them.

![A code review in Pinrail: the agent's findings on the diff of a pull request, one accepted and one waiting for your decision, with a note for the agent to hand over with it](.github/assets/review.png)

<table>
  <tr>
    <td><img src=".github/assets/change-map.png" alt="A change map: a pull request drawn as the parts it touches, with a part open beside its diff"></td>
    <td><img src=".github/assets/canvas.png" alt="A design canvas: the steps of a setup wizard laid out side by side, with comments pinned to them"></td>
  </tr>
</table>

Your decision does not go back as a chat message that the agent has to
interpret. It goes back as data in a shape the agent knows before it asks,
with each verdict tied to the item it is about.

```mermaid
sequenceDiagram
  participant A as Your agent
  participant P as Pinrail
  A->>P: pinrail submit code-review --data review.json --wait
  Note over A: waits
  Note over P: you review and decide
  P->>A: your decision
  Note over A: carries on with it
```

When the agent reaches a step that needs you, it runs the `pinrail` command
with a review: the plugin to show it with, a title and a JSON payload.

```sh
pinrail submit code-review --title "Retry failed webhook deliveries" \
  --data findings.json --wait
```

You decide in the plugin's view. When you hand the review over, the command
prints your decision and exits, and the agent carries on:

```txt
r_01K5R2 · decided · Retry failed webhook deliveries
code-review · decided by maya at 2026-09-23 10:14

- **#1 accepted** `src/deliver.ts:42` — The worker sleeps for up to 31 seconds per delivery (major)
  > Agreed. Re-enqueue with runAt = now + backoff(attempt)
- **#4 rejected** `src/log.ts:18` — The give-up log should say why (nit)
  > Fine as it is; the log already has the delivery id.

Undecided: #2, #3, #5
```

The command's exit code says how the review ended: decided, discarded with
an instruction to stop, withdrawn or expired. When you ask for changes, the
agent submits a new round, and the app shows your earlier verdicts beside
it. See [Reviews](https://pinrail.dev/reviews/) on the website and
[Reviews](https://pinrail.dev/docs/concepts/reviews/) in the documentation.

## Everything that needs you, in one inbox

Reviews, questions and agents that wait for a permission arrive in one
list, from every agent and every project. What waits on you comes first,
and your agents' updates follow. Pinrail notifies you when something new
arrives. See [The inbox](https://pinrail.dev/docs/using/inbox/).

![The inbox: a list review, a code review, a permission request, a question, a change map, a video, an image and a design canvas wait on you, with updates from sessions and work items under them](.github/assets/inbox.png)

## Work items for your agents

You and your agents share work items, which have sub-items and
dependencies. Agents add items, break them into sub-items and take the
next ready one on their own. Each item keeps the context of its work: its
sessions, its reviews, its questions and the agent's comments.

Add an item from any page with the quick add dialog, and start an agent on
it at once. Queue the items you want done first, and put an item on hold
to keep agents off it.

![The Work items page: a plan of items with their status and the agent that works on each, and one item open beside it with its dependencies, reviews and sessions](.github/assets/work-items.png)

See [Work items](https://pinrail.dev/work-items/) on the website and
[Work items](https://pinrail.dev/docs/using/work-items/) in the
documentation.

## Your data stays on your machine

The app serves its API on loopback only (`127.0.0.1`), and keeps your sessions,
work items and reviews locally. The browser extension talks only to your local
Pinrail app and redacts cookies, authorization headers, token-like storage and
sensitive form fields before anything leaves Chrome. The app sends anonymous
[usage data and crash reports](https://pinrail.dev/docs/using/privacy/),
which you can turn off.

## Getting started

1. **Install Pinrail** on macOS or Linux with
   `curl -fsSL https://pinrail.dev/install.sh | sh`, which installs the app
   and the `pinrail` command. You can also download an installer for macOS,
   Linux or Windows from [pinrail.dev/download](https://pinrail.dev/download/)
   or the [latest release](https://github.com/forgeplane/pinrail/releases/latest).
   On macOS, the app is signed and notarized.
2. **Click Set up Pinrail** on the welcome screen that opens the first
   time. Pinrail installs the `pinrail` command, connects the agents it
   finds on your computer (installing their skill and session hooks), and
   installs the recommended plugins.
3. **Add the Chrome extension** (optional) from the
   [Chrome Web Store](https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp),
   open the side panel, and click **Connect to Pinrail** to pair it with a
   matching code.
4. **Start your first session** from Pinrail or Chrome's side panel — or ask
   an agent in your own terminal to try a structured review:

   ```txt
   Review my uncommitted changes or last commit, and send your comments through Pinrail.
   ```

   Or ask it to draft a plan for you to review:

   ```txt
   Read this repository, propose one improvement, and send the plan through Pinrail to review.
   ```

[Your first review](https://pinrail.dev/docs/getting-started/first-review/)
walks through this,
[The browser extension](https://pinrail.dev/docs/browser/) covers picking,
recording and live tabs, and
[Instructing an agent](https://pinrail.dev/docs/agents/instructing/) shows
how to make an agent ask at the steps you choose, every time.

## Plugins

Each kind of review is a plugin: the payload an agent sends, the decision
you give back, and the view you decide in. Six core plugins come with the
app:

| Plugin | Review |
|---|---|
| [`code-review`](plugins/code-review) | A diff with the agent's proposed review comments, each accepted, rejected or edited. |
| [`change-map`](plugins/change-map) | A pull request mapped by the parts it touches, with diffs, screenshots and diagrams. |
| [`list`](plugins/list) | Items grouped under headings, each accepted or rejected with a note. |
| [`feedback`](plugins/feedback) | Questions answered in one pass: choices, yes or no, and free text. |
| [`markdown`](plugins/markdown) | A document, such as a plan or a spec, read and commented on section by section. |
| [`image`](plugins/image) | Generated images to choose between, with boxes and pins on what to change. |

<table>
  <tr>
    <td><img src=".github/assets/image.png" alt="The image plugin: candidate illustrations, with a box drawn on the part to change"></td>
    <td><img src=".github/assets/feedback.png" alt="The feedback plugin: questions with choices, yes or no, and a comment"></td>
  </tr>
</table>

Sample plugins in
[forgeplane/pinrail-plugins](https://github.com/forgeplane/pinrail-plugins)
show what else a plugin can do. They cover HTML pages, emails, calendars,
logos, colour palettes, 3D models, animations, audio, video, design
canvases, before-and-after comparisons and trades. Each one is released as
a zip, which you install in the app's *Settings › Plugins*. The
[plugin gallery](https://pinrail.dev/plugins/) on the website shows each
one in use.

![The sample plugins in forgeplane/pinrail-plugins, each showing a review](.github/assets/plugins.png)

### Writing a plugin

A plugin is a manifest, two JSON schemas and an HTML view, with no build step
needed. `pinrail plugins new <name>` creates one, and the plugin SDK,
[`pinrail-sdk`](https://www.npmjs.com/package/pinrail-sdk), runs its view in a
browser without the app and tests it with Playwright. Views can also be
built with React, Vue, Svelte or any other framework. See
[Writing a plugin](https://pinrail.dev/docs/building/writing/).

## Repository

| Directory | Contents |
|---|---|
| [`desktop/`](desktop/) | The app: a Tauri shell and a React UI. |
| [`crates/`](crates/) | The Rust crates: the app's core (API, storage, plugins), the terminal host and what they share. |
| [`crates/cli/`](crates/cli/README.md) | The `pinrail` command that agents run. |
| [`extension/`](extension/README.md) | The Chrome and Chromium browser extension. |
| [`plugins/`](plugins/README.md) | The core plugins. |
| [`packages/`](packages/) | Shared UI and client packages (API client, terminal, thread, markdown, agent icons). |
| [`sdk/`](sdk/README.md) | The plugin SDK, its development shell and its test harness. |
| [`skill/`](skill/) | The skill that teaches an agent to use Pinrail. |
| [`e2e/`](e2e/README.md) | End-to-end tests of the CLI, the app UI and the browser extension. |
| [`docs/`](docs/) | The documentation, published on the website. |
| [`website/`](website/) | The website. |

## Development

Node and Zig are pinned in `mise.toml`, which `mise install` sets up, and
Rust in `rust-toolchain.toml`, which rustup reads on its own.

```sh
mise run dev:desktop        # the app with live reload
mise run test               # every test suite
mise run lint               # rustfmt, clippy, the type check and the licences, as CI runs them
```

[CONTRIBUTING.md](CONTRIBUTING.md) describes each test suite and how to run
it. Read it before you open a pull request. To report a vulnerability,
follow [SECURITY.md](SECURITY.md).

## License

Pinrail is licensed under the [Apache License 2.0](LICENSE). See
[`NOTICE`](NOTICE) for the copyright and the third-party notices.
