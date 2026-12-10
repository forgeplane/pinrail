---
title: Your first review
description: "Ask your agent to check with you through Pinrail, decide in the app, and watch the agent carry on with your answer."
---

The quickest way to see Pinrail at work is to have your agent ask you something. The setup's last screen starts your first session with such a request. Once an agent is connected, a request in your own words is enough: Pinrail's skill tells the agent how to submit a review and how to read your decision.

```mermaid title="The steps on this page"
sequenceDiagram
  participant A as Your agent
  participant W as Pinrail
  A->>W: pinrail submit … --wait
  Note over A: waits
  Note over W: you decide in the app
  W->>A: your decision
  Note over A: carries on with it
```

## Before you start

- Pinrail is running. See [Install](/docs/getting-started/install/).
- Your agent is connected. The setup connects the agents it finds, and so does **Connect** in [Settings › Agents](/docs/using/settings/#agents).
- The [Code review](/docs/plugins/code-review/) plugin is installed. The setup installs it, and `pinrail plugins install code-review` installs it later.

## 1. Ask your agent

The setup's last screen starts the agent for you.

![The setup's last screen: Pinrail is ready, start your first session. It names the agent and the folder, lists three requests, each with a Start button, and has a field for a request of your own.](screenshot:setup-start "The setup's last screen starts your first session.")

1. Choose the agent, when you connected several.
2. Choose the folder. Pinrail offers the folders your agents worked in, and **Choose another folder…** opens any other.
3. Click **Start** on this request, or write your own in the field under the requests:

   ```txt wrap
   Review my uncommitted changes or last commit, and send your comments through Pinrail.
   ```

Pinrail starts the agent in that folder with the request as its first prompt, and opens its [session](/docs/using/sessions/), where you can watch the agent work in its terminal.

If you closed the setup, start the agent from the **New session** page with the same request, or give the request to an agent in your own terminal.

The agent reads the diff, attaches its findings to the lines they are about, and submits a code review with the `pinrail` command. Then it waits for your decision.

## 2. Decide

Pinrail notifies you, and the review waits in your inbox, under **Waiting on you**. It also shows in the agent's session. Open it:

- **Accept** the findings you want the agent to act on, and add a note to one of them, such as "and add a test for it".
- **Reject** one, with a reason.
- Press **Hand over**, or <kbd>⌘↵</kbd>.

:::tip
Leave an item without a verdict to see what happens: the app asks you to confirm, and the agent is told that the item is undecided.
:::

## 3. The agent carries on

Your decision reaches the agent as soon as you hand it over. The agent acts on the findings you accepted, follows your notes, and leaves the rejected ones alone.

If you **discard** the review instead, with the *Discard* button at the right of its header, the agent is told to stop the work the review was about, and is given your reason.

## More to try

Each official plugin is a different kind of review. Give your agent one of these requests to see the others. The setup's last screen offers the requests of up to three plugins that you installed, each with a **Start** button.

| Plugin | Request |
|---|---|
| [Markdown](/docs/plugins/markdown/) | Read this repository, propose one improvement, and send the plan through Pinrail to review. |
| [Feedback](/docs/plugins/feedback/) | Look at this project and ask me through Pinrail what to work on next. |
| [List](/docs/plugins/list/) | Find cleanup tasks or quick wins in this repository, and ask me through Pinrail which to tackle. |
| [Image](/docs/plugins/image/) | Make three versions of an icon for this project, and ask me through Pinrail which to keep. |

Install a plugin first if the setup did not: `pinrail plugins install image`, for example.

## Ask your agent for ideas

The skill also tells your agent which plugins are installed and what each one is for, so the agent can suggest where Pinrail fits in your work:

```txt wrap
Look at this project and suggest where you should ask me through Pinrail before you act, and which plugin you would use each time.
```

When you like a suggestion, make it part of the agent's instructions, so that it asks every time without being reminded. [Instructing an agent](/docs/agents/instructing/) shows how.

## What the agent runs

The agent does all of this with the `pinrail` command. You can run the same steps yourself, to see exactly what an agent sends and what it gets back.

:::tip[To send a sample review]
`pinrail submit list --sample --wait` sends the List plugin's own sample and waits for your decision, in one command.
:::

### The payload

Every review belongs to a plugin, and its payload is JSON in the shape that the plugin describes. `pinrail plugins describe list` prints the List plugin's schema and an example. A list review of two items looks like this:

```json title="triage.json"
{
  "summary": "Sentry triage for **acme-api**, last 7 days.",
  "groups": [
    {
      "title": "acme-api",
      "items": [
        {
          "id": 101,
          "severity": "blocker",
          "title": "Ecto.StaleEntryError in Tickets.close/1 (312×)",
          "body": "Two workers close the same ticket; the second update hits a stale row."
        },
        {
          "id": 102,
          "severity": "minor",
          "title": "Mute the flaky image resize timeout",
          "body": "Only on the staging worker."
        }
      ]
    }
  ]
}
```

### The command

```sh
pinrail submit list --title "Sentry triage" --data triage.json --wait
```

The command prints the review's id, then waits until you decide in the app.

### The decision

When you hand the review over, the command prints your decision as Markdown:

```md
r_01K5… · decided · Sentry triage
list · decided by alice at 2026-09-23 10:14

## acme-api

- **#101 accepted** — Ecto.StaleEntryError in Tickets.close/1 (312×) (blocker)
  > and add a test for the race
- **#102 rejected** — Mute the flaky image resize timeout (minor)
  > it's flaky on production too, fix it instead
```

The command exits with code `0` when the review is decided, and with code `5` when you discard it. A script can ask for JSON instead and branch on it. See [Scripts and CI](/docs/agents/workflows/) and [The CLI](/docs/agents/cli/).

## Next

- [Instructing an agent](/docs/agents/instructing/): tell your agent when to ask, so that it asks without being reminded.
- [Plugins](/docs/plugins/): what each plugin shows, and a block of instructions ready to paste.
