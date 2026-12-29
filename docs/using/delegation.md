---
title: Delegating to other agents
description: "Let an agent start other agents in sessions of their own, give them tasks, and stop them, while you follow every session in the app."
---

An agent can hand parts of its work to other agents. From its own session, it starts agents in new sessions, gives each one a task, waits for them, reads what they did, sends them more work, and stops them. You ask for this in plain words, such as "have another agent review this change", and the agent does the rest.

Each agent it starts works in a session of its own, which you follow as you follow any session: you can open it, read its thread, answer its questions and approve its reviews. The app shows which session started which, so you can tell at a glance where each piece of the work comes from.

![A session in acme/api whose agent rolls out export limits to the clients. In the sidebar, three sessions sit under it, each indented: one for the web app that has finished, one for the helpdesk that is still at work, and a review of the rate limiter. The thread shows the person's request, the agent's statuses, and a line for each session it started, for the message it sent one and for the one it stopped.](screenshot:delegation "A session that started three others: they sit under it in the sidebar, and its thread shows what it did with them.")

## Before you start

The commands that start and stop agents act as you, so they work only while the setting `runtime.cli_control` is on. The setting has no switch in the app: set it in `settings.json`, as [Where settings are stored](/docs/using/settings/#where-settings-are-stored) describes. With it on, any program that you run, including an agent, can act as you. See [Who can act as you](/docs/concepts/trust/#who-can-act-as-you).

Agents learn how to delegate from the Pinrail skill. If you installed the skill before this feature, update it in **Settings › Agents**. An agent that needs the details reads them with `pinrail docs delegating`, and the [CLI reference](/docs/agents/cli/) lists every command.

To clear finished sessions out of the sidebar, ask the agent to archive the ones that it started. It can also bring them back. It cannot archive your other sessions.

## What you see in the app

### In the sidebar

The sessions that an agent started sit under its session, indented, and stay in its group even when they work in another repository. The session that started them shows how many there are at the end of its row, and the chevron before its icon hides or shows them. While they are hidden, the count turns orange when one of them needs you.

To list every session on its own row instead, turn off **Nest started sessions** in the menu at the top of the sessions list. Each started session then shows a small arrow that names the session that started it when you point at it. A started session whose parent is not listed, for example because a filter hides it, shows the same arrow.

![The sidebar with Nest started sessions turned off. The three started sessions are rows of their own, under their own repositories, each with an arrow after its title.](screenshot:delegation-flat "With nesting off, each started session is a row of its own, with an arrow that names its parent.")

### In the session that started them

The header of a session that started others shows their agents' icons and how many there are, such as **3 started sessions**. Beside the number, it shows how many need you or, when none does, how many are working. Click it to list them, and click a session to open it.

The list groups the sessions by state, and those that need you come first. The line under a name shows what the agent is doing or what it needs from you. The stopped sessions are hidden until you click **Stopped**.

A number beside a name shows how many sessions that session started in turn. Click the number to show them under it. The number is orange when one of them needs you.

![The header of the session that started three others, with its list open. The sessions are grouped by state, each with when it last changed.](screenshot:delegation-started "The list of the sessions it started, grouped by state.")

Its thread has a line for each thing its agent did with another session, in order with its statuses:

- **Started**, with the session and the task the agent gave it.
- **Message to**, with the session and the message the agent sent it. A message sent to several sessions at once has one line, such as **and 3 more**.
- **Stopped**, when the agent stopped a session it had started.

Click a line to read the whole task or message, and to see every session a message went to.

A session you stopped yourself, or one that ended by itself, adds no line here. Its own thread says so.

### In a started session

The header of a started session ends with **from** and the name of the session that started it, which opens that session. Its thread starts with **Session started from** that session. The task it was given, and every message that session sent it, show the sending agent's icon, so you can tell them from your own messages.

![The thread of the web app session. It starts with Session started from the parent session. The first task and a later message each show Claude Code's icon at the right, under From and the parent session's name. The agent's replies and statuses follow, up to its finishing.](screenshot:delegation-child "A started session's thread: its task and the parent's messages carry the parent agent's icon.")

When a started agent asks a question or submits a review, it reaches you as any agent's does, in your inbox and in its session. The agent that started it waits for you, and does not answer for you.

## Use cases

### Split a change across repositories

You finish a change in one repository, and others need to follow it. Ask your agent to start one agent per repository:

> The export limits are live in the API. Start an agent for the web app and one for the helpdesk to show the new limit message, and tell me when both are done.

Each agent works in its own repository and session, and its reviews and questions reach you as they come. Your agent waits for them, reads their notes, and tells you what each one changed.

### Have a second agent review the work

Ask your agent to have its change reviewed before you look at it:

> Before you send me the rate limiter for review, have another agent review it, and fix what it finds.

The reviewer works in a session of its own and starts with no knowledge of how the change was made. Your agent reads its findings, fixes them, and stops the reviewer. The review you then receive has already been through one round.

### Compare two agents on the same task

Ask your agent to give the same task to two different agents:

> Have Codex and Claude Code each write a migration for the new invoices table, then compare the two.

Both sessions sit under yours, so you can open them side by side. Your agent reads both results and tells you how they differ.

### Hand off a long task and keep going

Ask your agent to start a long task, such as updating a dependency across many packages, in a session of its own, and to carry on with its own work. It checks back when the other agent has finished, needs you, or has stopped.

### Run a task on another machine

Name one of your [remote hosts](/docs/using/remote-hosts/) and a folder on it when the task needs that machine, such as a build on Windows or a test that needs a GPU:

> Start an agent on windows-pc, in ~\code\app, to find out why the installer test fails there.

Your agent starts the other one with `pinrail start --host`. It waits for it, reads its notes and sends it messages as it does with an agent on this computer.
