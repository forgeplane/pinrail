---
title: Supported agents
description: "What Pinrail does with each coding agent: its skill, its status reports, and whether Pinrail starts, resumes and messages it."
---

Pinrail works with any agent that can run the `pinrail` command. For the agents on this page it does more: it installs its skill, shows what the agent is doing, and starts, resumes and messages the agent. The tables show what each agent supports, and the sections under them say what Pinrail installs for each one.

You connect an agent with **Connect** in [Settings › Agents](/docs/using/settings/#agents). For each of the eight agents in the tables, connecting installs two things together: Pinrail's skill, which tells the agent how to use the `pinrail` command, and what reports the agent's state, which is a set of hooks, an extension or a plugin, depending on the agent. **Update** brings both up to date after an update of Pinrail, and **Remove** takes both away.

In the tables, **✓** means yes, **—** means no, and **◐** means partly, with a note under the table.

## What Pinrail shows

| Agent | Working | Permission | Answer | Finished |
|---|:-:|:-:|:-:|:-:|
| **Claude Code** | ✓ | ✓ | ✓ | ✓ |
| **Codex** | ✓ | ✓ | — | ✓ |
| **OpenCode** | ✓ | ✓ | ✓ | ✓ |
| **Copilot CLI** | ✓ | ✓ | ✓ | ✓ |
| **Cursor** | ✓ | ◐ | — | ✓ |
| **Grok CLI** | ✓ | ✓ | ✓ | ✓ |
| **Pi** | ✓ | ◐ | ✓ | ✓ |
| **Antigravity CLI** | ✓ | ◐ | ◐ | ✓ |

- **Working**, **Permission**, **Answer** and **Finished** are the states that a connected agent reports: that it works on a turn, waits for a permission, waits for your answer to a question it asks in its terminal, and has finished its turn. See [What the agent is doing](/docs/concepts/sessions/#what-the-agent-is-doing).
- **Cursor** has no hook for a permission. Pinrail shows one only in a session that it runs, and only while you are not looking at that session's terminal.
- **Pi** has no permission checks of its own. Pinrail shows a confirmation that one of Pi's extensions asks for.
- **Antigravity CLI** has no hook for a permission or a question. Pinrail shows them only in a session that it runs, from what the agent reports in its terminal.

## What Pinrail controls

| Agent | Start | Resume | Messages | Open in Pinrail | Attached files |
|---|:-:|:-:|:-:|:-:|:-:|
| **Claude Code** | ✓ | ✓ | ✓ | ✓ | ✓ |
| **Codex** | ◐ | ✓ | ✓ | — | — |
| **OpenCode** | ✓ | ✓ | ✓ | — | ◐ |
| **Copilot CLI** | ✓ | ✓ | ✓ | — | — |
| **Cursor** | ✓ | ✓ | ✓ | — | — |
| **Grok CLI** | ✓ | ✓ | ✓ | — | — |
| **Pi** | ✓ | ✓ | ✓ | — | — |
| **Antigravity CLI** | ◐ | ✓ | ✓ | — | — |

- **Start** and **Resume** run the agent in Pinrail's [terminal host](/docs/concepts/terminal-host/). **Codex** and **Antigravity CLI** choose their own session id, which Pinrail learns from their hooks, so Pinrail starts them only once they are connected. The **New session** page says so and offers **Connect**. Pinrail starts the other agents whether they are connected or not.
- **Messages** are the messages you send from a session, which Pinrail types into the agent's terminal once the agent is idle. A connected agent reports when it is idle. While an agent is not connected, Pinrail knows only what the agent reports in its terminal. An agent that reports nothing there, such as Cursor, then receives a message when you choose **Type now**. See [Messages to the agent](/docs/concepts/sessions/#messages-to-the-agent).
- **Open in Pinrail** opens a session that still runs in your own terminal, by starting a second process of the agent on the same session. Pinrail offers it only for Claude Code. Any of these agents can be resumed in Pinrail once its session has stopped. Pinrail cannot tell whether a session still runs when its agent is not connected and Pinrail did not start it. It then offers **Open in Pinrail** for any of these agents, so close the session in your terminal first.
- **Attached files** means that Pinrail lets the agent read the files you attach to a message without asking for a permission. Pinrail does this for Claude Code in the sessions that it runs, and for **OpenCode** through its plugin, so only while OpenCode is connected. Pinrail changes nothing for the other agents, which ask, or not, as their own permission settings say. Copilot CLI, for example, asks before it reads a file outside the folder it works in, and Pi reads the files without asking.

## Subscription limits

The button beside **Settings** at the bottom of the sidebar shows how much is left of your agents' subscription limits, such as the 5-hour and weekly limits of a Claude plan, and the time until each limit resets. The button turns amber when 20% or less of a limit is left, and red when nothing is left.

![The Agent usage popover above its button at the bottom of the sidebar. Claude Code has 62% left of its 5-hour limit and 16% of its weekly limit, which shows in amber. Codex has 88% and 59% left. Each limit shows the time until it resets.](screenshot:agent-usage "The limits of Claude Code and Codex, with the weekly limit of Claude Code nearly used up.")

Pinrail shows the limits of **Claude Code**, **Codex**, **Antigravity CLI** and **Grok CLI** when they are installed on this computer and signed in with a subscription. When there are no limits to show, the button's popover says why.

Pinrail runs each agent's own program to read its limits, and never reads your sign-in. This sends no prompt to a model. The limits are read again when they are more than 15 minutes old, or when you choose **Check again**. When a check fails, Pinrail shows the last known limits and when they were read.

## Agents that get the skill only

Pinrail installs its skill for these agents too. They can ask you questions, submit reviews and use work items. Pinrail does not show their state, and does not start or resume them.

| Agent | Skill folder | Sessions |
|---|---|:-:|
| **Amp** | `~/.config/amp/skills` | ✓ |
| **Augment CLI** | `~/.augment/skills` | — |
| **Cline** | `~/.cline/skills` | — |
| **Goose** | `~/.config/goose/skills` | ✓ |
| **Hermes Agent** | `~/.hermes/skills` | ✓ |
| **Kiro CLI** | `~/.kiro/skills` | ✓ |

**Sessions** means that the agent names its session to the `pinrail` command, so that what it sends shows as one [session](/docs/concepts/sessions/). What the other agents send shows in the inbox, under no session.

## Each agent

Each section lists what **Connect** installs for the agent. The paths are the agents' defaults. Where an agent moves its configuration folder with a variable, such as `CLAUDE_CONFIG_DIR`, Pinrail follows it. Pinrail adds its own entries beside yours and changes nothing else in a file. The versions are the ones Pinrail was tested with, not minimum versions.

### Claude Code

- **Skill:** `~/.claude/skills/pinrail`.
- **Hooks:** in `~/.claude/settings.json`, or in the `settings.json` in `$CLAUDE_CONFIG_DIR`.
- Claude Code also reports its state in its terminal. A session that Pinrail runs therefore shows Working, Needs you and Finished even when Claude Code is not connected.
- Tested with Claude Code 2.1.339.

### Codex

- **Skill:** `~/.codex/skills/pinrail`. With it, Pinrail writes `~/.codex/rules/pinrail.rules`, a rule that runs the `pinrail` command outside Codex's sandbox, so that the command reaches the app. Codex applies the rule to a plain command, and not to one in a pipe or a heredoc.
- **Hooks:** in `~/.codex/hooks.json`, or in the file in `$CODEX_HOME`. Pinrail trusts them in Codex, so that Codex does not ask you to.
- Codex reports no question that it asks in its terminal.
- Pinrail starts Codex only once it is connected.
- Tested with Codex 0.172.0.

### OpenCode

- **Skill:** `~/.config/opencode/skills/pinrail`.
- **Plugin:** `~/.config/opencode/pinrail-opencode/tui.js`, which Pinrail adds to the `plugins` list in `~/.config/opencode/cli.json`. Both follow `$XDG_CONFIG_HOME`.
- The plugin also lets OpenCode read the files attached to a session without asking.
- Tested with OpenCode 2.0.20.

### Copilot CLI

- **Skill:** `~/.copilot/skills/pinrail`.
- **Hooks:** in `~/.copilot/hooks/pinrail.json`, or in the file in `$COPILOT_HOME/hooks`.
- Copilot CLI reports a session at its first prompt, not when it starts. It runs no hook when you interrupt a turn or decline a permission. In a session that Pinrail runs, the agent's terminal reports the end of such a turn.
- Tested with Copilot CLI 1.0.122.

### Cursor

- **Skill:** `~/.cursor/skills/pinrail`.
- **Hooks:** in `~/.cursor/hooks.json`. They are for Cursor's CLI, `cursor-agent`.
- Cursor has no hook for a permission, and reports no question that it asks in its terminal.
- Tested with `cursor-agent` 2026.11.22.

### Grok CLI

- **Skill:** `~/.grok/skills/pinrail`.
- **Hooks:** in `~/.grok/hooks/pinrail.json`, or in the file in `$GROK_HOME/hooks`. Grok runs no hook in a folder that you have not trusted in Grok.
- Tested with Grok 1.0.89.

### Pi

- **Skill:** `~/.pi/agent/skills/pinrail`.
- **Extension:** `~/.pi/agent/extensions/pinrail.ts`, or the file in `$PI_CODING_AGENT_DIR/extensions`. Pi loads it when it starts.
- Tested with Pi 1.5.2.

### Antigravity CLI

- **Skill:** `~/.gemini/antigravity-cli/skills/pinrail`.
- **Hooks:** a hook named `pinrail` in `~/.gemini/config/hooks.json`.
- Antigravity CLI reports a conversation at its first prompt, and reports nothing when you resume one until the next prompt.
- Pinrail starts Antigravity CLI only once it is connected.
- Tested with `agy` 1.5.26.
