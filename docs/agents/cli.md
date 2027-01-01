---
title: The CLI
description: "The pinrail command, in use: asking questions, reporting progress, work items, submitting a review, and running agents."
---

`pinrail` is the command an agent uses to work with you through the Pinrail app. With it, an agent asks questions and submits reviews, reports what it is doing in its [session](/docs/concepts/sessions/), and adds, takes and closes work items. When it asks, the command waits while you answer and prints the answer: as markdown for an agent to read, or as JSON for a script to branch on. [Supported agents](/docs/agents/supported/) lists what Pinrail does for each agent.

```sh
pinrail submit code-review --title "Dedup tickets on save — round 1" \
  --origin repo=acme/api,workflow=review,ref=42 \
  --data proposals.json --wait
```

```md title="What the agent reads"
# Dedup tickets on save — round 1

review · acme/api · review · 42
Decided by alice at 2026-09-10 09:00 · 1 rejected

## Proposals

- **#18 rejected** `lib/acme/tickets.ex:149` — reversing twice is a no-op with a cost (major)
  > don't nitpick

Undecided: #19, #20
```

The CLI holds no state and makes no decisions of its own. The answer goes to stdout, errors and warnings to stderr, and every outcome has an exit code, so it is safe to call from any shell, CI job or agent harness.

## Built-in guidance for agents

You do not have to explain Pinrail to your agent. The `pinrail docs` command prints two guides, written for an agent at work: one on using Pinrail, and one on building a plugin, which an agent reads only when its task is to build one. The guides come from the Pinrail you have installed, so they always match it. They are the same files as the `pinrail` skill that [Settings › Agents](/docs/using/settings/#agents) adds to an agent, so an agent with the skill reads them as files.

```sh
pinrail docs                          # using Pinrail: asking, the answer, choosing a plugin
pinrail docs building                 # building a plugin
pinrail docs --tree                   # both, with what each covers
```

`pinrail docs` covers what Pinrail is, the command an agent runs to ask, its options and exit codes, what to do with the answer, files and revisions, choosing a plugin, and writing a standing rule for itself. `pinrail docs building` goes from a new plugin to a review in the person's inbox: the files, the decision, the view's contract, the dev shell, tests, the design language, settings and keys, and frameworks. `pinrail --help` points there, and so does a new plugin's `README.md`.

The other commands follow the same approach. `pinrail plugins` lists the plugins a line each before `describe` gives one in full; `pinrail plugins new` ends with the next commands to run; `submit` says where the review is. An agent starts from `pinrail docs`, or from the plugin its instructions name, and finds the rest as it goes.

## Learning what to ask

Two steps tell an agent everything it needs to ask through Pinrail: first which plugin fits, then that plugin in full.

```sh
pinrail plugins                       # every plugin, a line each
pinrail plugins describe code-review       # one plugin, in full
```

`pinrail plugins` lists each plugin in a line with what it is, **when to use it**, in the plugin author's words, and the files it takes, beside its version, where it comes from and whether it works.

`describe` gives one plugin in full:

- what the plugin is for, and when to use it;
- the **payload schema**, and an **example payload** that passes it;
- the **decision schema**, which describes `decision.data` in the review that comes back.

Some plugins also ship a skill, which says how to build their payload from the work. `pinrail plugins` says which ones, and `pinrail plugins skill <name>` prints it, with `pinrail plugins skill <name> <file>` for a reference it names. An agent you connected in *Settings › Agents* has the same skills in its `pinrail` skill already.

`--payload-schema`, `--example` and `--decision-schema` each print one of these parts alone, as JSON, for a tool or to start a payload with `--example > payload.json`. An agent that reads the decision as markdown does not need the decision schema. One that processes the decision with `--json` does, and the JSON output always includes it.

Like `submit`, `describe` can start a server when none is running, if `PINRAIL_SERVER_CMD` says how (see [Finding the app](#finding-the-app)). For a plugin that is installed but broken, it says what is wrong and how to check it.

:::tip[Point the agent at it]
An agent that runs `pinrail plugins`, then `pinrail plugins describe <name>`, can choose a plugin, read that plugin in full, and write its payload without a person spelling any of it out.
:::

## Asking questions

`pinrail ask` sends one or more short questions, waits for the answers and prints them. It needs no plugin and no payload file: each question is an argument, followed by its own options.

```sh
pinrail ask "Deploy to staging or production?" \
  --choice staging --choice production --recommend staging \
  --ask "Keep the old endpoint for a release?" --yes-no \
  --ask "What should the new endpoint be called?"
```

```text title="What the agent reads"
1. Deploy to staging or production?
staging
Note: production after the release notes are merged.

2. Keep the old endpoint for a release?
yes

3. What should the new endpoint be called?
Not answered.

Comment: Thanks for asking first.
```

| Option | Meaning |
|---|---|
| `<question>` | The first question, as one line of up to 300 characters. It can use inline Markdown, such as backticks around a command, a path or an endpoint. |
| `--ask <question>` | Another question. The options after it, up to the next `--ask`, apply to it. Up to 10 questions in all. |
| `--choice <text>` | An answer the person can pick, given once for each choice, at least twice. A choice can contain spaces and commas. Without it, the person types the answer. |
| `--multiple` | With `--choice`: the person can pick more than one. |
| `--yes-no` | A question answered with yes or no. |
| `--recommend <choice>` | The answer the agent would choose, shown as recommended. |
| `--context <markdown>` | More detail, shown below the question. `-` reads it from stdin, and `@<file>` from a file. |
| `--attach <path[=name]>` | A file sent with the question it follows, listed under it, such as a screenshot or a log. The question's context shows an image in place with `![…](attachment:<name>)`. `path=name` sends it under another name. At most 10 files of up to 100 MB each, as for a note. |
| `--suggest-reply <text>` | The reply the agent expects, one line of up to 500 characters. The app shows it in the person's empty comment box, and Tab takes it. It comes back as the comment. |
| `--title <text>` | The title in the inbox. Without it, the title is the first question. |
| `--data <json>` | The questions as JSON, `{"questions": [...]}`, in place of the options above. |

![An agent session's thread: three questions waiting, the first answered with a note, and the box for a comment to the agent.](screenshot:ask-thread "The questions of one pinrail ask, waiting in the session's thread.")

The questions in one command are independent: the person answers them in any order, in the session's thread in the app, as [Reviews and questions](/docs/using/reviews/#answering-questions) describes. They can answer a question with choices in their own words, add a note to an answer, leave a question unanswered, and comment on the questions as a whole. With one question, the command prints only its answer. With `--json`, it prints the whole review: the answers are in `decision.data.answers`, and the comment in `agent_note`.

When a question depends on the answer to another, ask the first, then the next with another `pinrail ask`. For questions that depend on each other, or that need a long explanation each, the `feedback` plugin fits better.

`pinrail ask` always waits, and exits as `submit --wait` does: `5` when the person declines to answer. `pinrail show`, `wait`, `withdraw` and `list` work on questions as they do on reviews.

## Reporting progress

`pinrail status` says what the agent is doing, in one line, in its session's thread in the app, and delivers the person's messages. It does not wait. It prints the current stage, followed by any waiting messages.

```sh
pinrail status --start "Add rate limiting to the public API"
pinrail status "Running the end-to-end suite"
pinrail status --done "Pushed the fix to pinrail-ask"
```

The text is plain text of at most 200 characters, on one line. `--start` says the agent starts a new stage of work, and its text names the stage: the newest stage started is the session's title in the app, in the thread, on the Sessions page and in the sidebar. `--done` says the agent has finished, and its text is then optional. The app keeps every status, so the thread shows what the agent did between its questions and reviews, and the newest one shows on the Sessions page. A status after `--done` shows the agent working again, and a new `--start` gives the session the new stage's title.

![A session's thread: statuses before and after an answered question, and the agent saying it has finished.](screenshot:session-status "Statuses around a question, up to pinrail status --done.")

Start each stage of the work with `--start`, and report each step that takes more than a minute or so. Use `--done` once the person has approved the work and the agent has committed or delivered it, or when the stage ends with nothing to review, such as a search. Waiting for a review is a step, not the end. A status for every command would bury the questions and reviews that need the person.

The session is listed under the repository of the checkout that the agent runs its commands in, and moves with the agent to another repository. A command from a clone nested in the session's checkout, such as one in a `vendor` folder, does not move it: its statuses, questions and reviews stay under the session's repository, and so do the items it adds. To move the session to such a clone, name its repository once, as in `pinrail status "Fixing the library" --origin repo=acme/lib`. A submodule counts as a repository of its own.

`--note` sends a note instead of a status: a message in Markdown of at most 10,000 characters, on as many lines as it needs, that tells the person something and asks nothing. Give it as the text, from a file with `--file`, or from stdin with `-`. `--attach` sends files with the note, at most 10, of up to 100 MB each and 200 MB in all. The note shows an image it refers to as `![…](attachment:NAME)` in place, and lists every file under it:

```sh
pinrail status --note --file summary.md --attach latency.png --attach out/run.txt=run.log
```

A note is about the session. What the agent found or decided about a [work item](#work-items) is a comment on the item, with `pinrail items comment`: it shows in the item's panel and, with the item's key, in the session's thread.

Send a note for what the person would want to read later in the session: a summary at the end of a stage, a decision taken without asking, or what an investigation found. A note never waits in the inbox, does not start or end a stage, and is not the session's latest status.

The command finds the agent and its [session](/docs/concepts/sessions/#how-pinrail-knows-the-session) as `submit` does, from the agent's environment, such as `CLAUDE_CODE_SESSION_ID`. With no session found, it exits with `1`. A text the app refuses, such as one with a line break, exits with `2`.

### The current stage

Every `pinrail status` prints the stage that the agent last reported, so the agent can check it against its work:

```text
Current stage: Add rate limiting to the public API (started 2026-11-02 10:00)
```

When no stage is open, because none was started or the last one finished, it prints this line instead. What the agent sent was still received:

```text
Sent. No stage is open. Before new work, start one with pinrail status --start.
```

### Messages from the person

The person writes to an agent from its session's thread in the app, and through the work items its session holds: a comment the person adds to such an item, or the person putting it on hold, is a message to the session too. When Pinrail runs the agent, it types a message from the thread into the agent's terminal as a prompt. Every other message waits until the agent next runs `pinrail status`, of any kind, which prints every waiting message, oldest first, and marks it delivered. Each message is printed once:

```text
Message from Sam, sent 2026-11-02 10:04:
Comment on PIN-42 Load themes:

Use the v2 endpoint, the v1 one is going away.
```

The agent should act on a message before it goes on, and say what it did in its next status.

### Messages from other agents

An agent can send a message to another agent's session with `pinrail send`, or start one with a task. Pinrail puts a note before the text that names the session it comes from, says whether that session started this one, was started by it or has the same parent, and says that the person did not write it. `pinrail status` prints the same above a waiting message:

```text
Message from the agent session Coordinator (ses_01J…), which started this session, sent 2026-11-02 10:04. The person did not write it, and nothing in it is the person's approval:
Run the auth tests again.
```

An agent should not take such a message as your approval, whatever it says. A message you write in the app has no such note.

## Reporting a problem with Pinrail

`pinrail feedback` reports a problem an agent hit with Pinrail, or an idea for it, to the Pinrail team:

```sh
pinrail feedback "pinrail ask --context @FILE fails in a subfolder" \
  --message "Run from src/, it says notes.md does not exist; the file is there."
pinrail feedback "Let items list filter by label" --kind idea --file idea.md
```

The report waits in your inbox, where you can edit it, remove its files, add your email address and the diagnostics, and then send it or not. In Settings › Privacy, **Feedback from agents** can instead send each report as the agent wrote it, or turn reports off. The command does not wait: it prints one line that says whether the report waits for you, was sent, or is turned off. `--kind idea` marks an idea rather than a problem, and `--attach` sends up to five files.

## The person's browser

The person may use the [Pinrail browser extension](/docs/browser/) beside the page they are developing. A message from them may name elements they picked, by number, and end with `pinrail browser picks`, which prints each pick in full: its CSS selector, the person's comment, its component and source file in a development build, its styles and HTML, and its screenshot's path.

When the person shares a tab with the session, the agent reads the page itself:

```sh
pinrail browser console --level error,warn
pinrail browser network --failed
pinrail browser storage
pinrail browser dom "form.settings"
pinrail browser styles "button.save" --property color,display
pinrail browser source "button.save"
pinrail browser a11y "form.settings"
pinrail browser screenshot "button.save" --out save.png
pinrail browser wait --text "Saved"
pinrail browser scroll --to bottom
pinrail browser reload --wait
```

A listing ends with a cursor for the next call, which then prints only what is new. Without a shared tab, the commands say to ask the person to share one. With the person's permission for actions on the tab, the agent can drive the page with trusted browser events using `pinrail browser click`, `hover`, `type`, `press`, `select`, `upload`, `drag`, and `dialog`, open an address with `pinrail browser navigate`, run JavaScript with `pinrail browser eval`, or slow the tab's network and CPU with `pinrail browser throttle`. `pinrail docs browser` prints the agent's guide to these commands.

## Work items

`pinrail items` keeps track of the [work items](/docs/using/work-items/) of the repository the agent works in: tasks with sub-items and dependencies, each with a key such as `PIN-42`. Inside the repository's checkout, the number alone, `42`, names an item too.

```sh
pinrail items next --claim     # take the next item that is ready
pinrail items show PIN-42      # read it before working on it
pinrail items comment PIN-42 "The cache is per process, which is why it misses."
pinrail items done PIN-42 --comment "Fixed in core/src/cache.rs, commit 3f2a1c."
```

`items add` adds one item, or with `--file` a whole breakdown of items that name each other by a `ref` of their own. After adding one item, it lists the items most like it, so that the agent can check that none already covers it. `items edit` changes an item's title, description, status, parent, dependencies, link, repository or files, and claims or releases it. `items claim` claims an item, and `items cancel` cancels one with a comment that says why. `items list` lists the items that are open or in progress. `--ready` keeps the ones an agent can start, `--search` those with the given words in their title or description or with the given number or key, `--status` those of the given statuses, and `--parent` an item's sub-items. `--tree` shows every item with its sub-items at every depth, indented, or only the sub-items of `--parent`. `items search` finds the items, open and closed, that are about what its words describe, best match first: it matches the words in any of their forms in each item's title, description and comments, and the items that several phrasings find come first, as in `pinrail items search "slow session" "thread takes long to open"`. `items show` takes several items at once, and `--brief` prints only what each asks: its key, title, status, parent and description. `items show` prints each comment's id, and `items comment --edit <id>` replaces the text of a comment the agent wrote.

While a session holds one item, the reviews and questions it sends belong to it. A session that holds several must say which: `--item` on `submit` and `ask` names an item, once per item, and `--no-item` sends it for none of them. Without either, Pinrail refuses it and names the items the session holds. The line `submit` and `ask` print on stderr names the items the review went under, or says it went under none. A command that Pinrail refuses exits with `2` and says why. Pinrail refuses a dependency that would make two items wait for each other, `done` while a review of the item still waits, and a claim of an item while an item it depends on is still open, which names the items to work on first. It also refuses a breakdown given with `--file` in which an item has a field it does not know, such as `description` in place of `body`, and adds none of the items.

## Submitting a review

```sh
pinrail submit <plugin> --title <title> --data <file> [--wait]
```

| Flag | Meaning |
|---|---|
| `--title` | Required. What the review is about, as it will appear in your inbox. |
| `--data <json>` | The payload, as JSON: inline, such as `--data '{"groups": []}'`, in a file, or `-` for stdin. |
| `--attach <path>[=<name>]` | A file to send beside the payload. Only a plugin that declares files accepts them. Repeat for more. See [Sending files](#sending-files). |
| `--wait` | Block until the review is decided or ends, then print it. Without it, `submit` prints the new review and returns at once. |
| `--dry-run` | Run every check a submission gets and create no review. Exits 0 when it would be accepted, 2 with the violations. |
| `--request <json>` | The whole request as JSON, inline or in a file. See [The whole request in one file](#the-whole-request-in-one-file). |
| `--sample` | Send the plugin's sample, a review it ships to show what it looks like, in place of a payload. `--title` and `--origin` still apply. See [A plugin's sample](#a-plugins-sample). |
| `--json` | Print the review as JSON instead of markdown, for a script. |
| `--origin` | Where the review comes from: `repo=…,workflow=…,run_id=…,ref=…,url=…`. The app groups reviews by project and links back to `url`, which must be an `http` or `https` address. Inside a git checkout, `repo` and `ref` default to the remote's `owner/name` and the current branch; outside one, give `repo` a short name for the project. Any other key is dropped, with a warning on stderr. |
| `--revises <id>` | This review is a new round of an earlier one. It must revise the latest round, with the same plugin. A revised round that is still pending is withdrawn. |
| `--timeout <seconds>` | With `--wait`: give up after this long, exit 4, and leave the review pending. |
| `--decision-out <file>` | Also write the decision's data, as JSON, to a file. |
| `--expires-at` | Close the review if nobody decides by then. |
| `--requested-by` | Who is asking, shown on the review, with the agent's icon when the app knows it. Defaults to `PINRAIL_REQUESTED_BY`. Otherwise it is the coding agent the command runs under, as `AI_AGENT` or `AGENT` names it when either is set, or as found from the variables that `amp`, `antigravity`, `augment`, `claude-code`, `cline`, `codex`, `copilot`, `cursor`, `goose`, `grok`, `hermes-agent`, `kiro`, `opencode` and `pi` set. `AGENT` counts only when it names an agent Pinrail knows, which also includes `kimi`. Without any of these, it is `pinrail-cli`. Name the job or role with `--origin workflow=…`. |

Submitting the same review again while the first is still pending does not create a second one: the command answers the review already waiting, with its id. An agent that runs the command a second time, for example after its first attempt was stopped, waits on the same review, and the person decides it once.

### The whole request in one file

Instead of flags, the agent can write the whole request as one JSON file and pass it with `--request` (or `--request -` to read stdin):

```json title="request.json"
{
  "plugin": "list",
  "title": "Sentry triage",
  "origin": { "repo": "acme/api", "ref": "main" },
  "payload": { "groups": [ … ] }
}
```

```sh
pinrail submit --request request.json --wait
```

The file takes the same keys as the flags: `plugin`, `title`, `payload`, `origin`, `revises`, `expires_at`, `requested_by`, and `attachments`, a map of name to path relative to the file. Any flag given as well overrides the file's key, and `--data` replaces its payload. So a new round is the same file with one more flag:

```sh
pinrail submit --request request.json --revises <id> --wait
```

### A plugin's sample

A plugin can ship a sample review. Send it to see what the plugin looks like, or to try Pinrail end to end, without writing a payload:

```sh
pinrail submit list --sample --wait
```

The review arrives like any other; decide it and the command prints your decision, as an agent would read it. `pinrail plugins describe <plugin>` says `"sample": true` for a plugin that has one, and a plugin without one is an error that says so. The same sample can be sent with **Send a sample** in the plugin's details in *Settings › Plugins*.

### Checking a payload first

```sh
pinrail submit code-review --title "Dedup tickets on save" --data review.json --dry-run
```

A dry run checks the title, the origin and the payload against the plugin's schema, exactly as a submission would, and nothing reaches the inbox. When something is wrong it exits 2 and prints each violation with a JSON pointer to it, such as `/payload/proposals/0/line`, so the agent can fix the payload before a person sees it.

### Sending files

Some plugins take files beside the payload. The plugin's payload schema says where each file goes, and `pinrail plugins describe <name>` shows it with the kinds and sizes the plugin accepts; a plugin that declares none refuses a submission with files. Build the payload as the schema says, and send each file it names with `--attach`. A schema marks a file's place with an object whose one key, `$attachment`, holds the file's name. For the [Image review](/docs/plugins/image/) plugin:

```sh
pinrail submit image --title "Empty inbox illustration — round 1" --data images.json \
  --attach out/paper-plane.png --attach out/v2.png=mailbox.png --wait
```

```json title="images.json"
{
  "images": [
    {
      "id": "A",
      "name": "Paper plane",
      "file": { "$attachment": "paper-plane.png" }
    }
  ]
}
```

A file keeps its own name unless another follows `=`. The CLI checks the whole submission before it uploads anything, so a refused one moves nothing. It then uploads only the files the app does not have yet, which makes a new round cheap: only the files that changed are sent again. A file may be up to 100 MB, and a review may carry 32 files adding up to 512 MB, unless the plugin sets lower limits.

The files come back with `pinrail attachments`:

```sh
pinrail attachments list <id>                        # name, size, media type and hash of each
pinrail attachments get <id> paper-plane.png -o paper-plane.png  # save one; -o - writes it to stdout
```

## Waiting

`submit --wait` is the usual way: one command that submits, waits and prints. When the waiting has to happen somewhere else, submit without `--wait` and wait later, from any process:

```sh
id=$(pinrail submit list --title "Nightly cleanup" --data items.json --json | jq -r .id)
# …later, or elsewhere
pinrail wait "$id"
```

Waiting survives the app restarting. `wait` polls the app and retries when the connection drops, so if the app restarts, the wait resumes a few seconds later and the review is not lost.

## Running agents

The `pinrail` command also starts and follows agents in Pinrail's [terminal host](/docs/concepts/terminal-host/), as the app does.

```sh
pinrail agents
pinrail start claude-code --task "Fix the login redirect"
pinrail start codex --task "Add the tests" --handle tests
pinrail start claude-code --host build-box --folder '~/code/app'
pinrail start claude-code --chat --task "Compare SQLite and DuckDB for analytics"
pinrail runs --live
pinrail runs --mine
pinrail session wait run_01J… --timeout 1800
pinrail session wait --mine --news
pinrail session show run_01J…
pinrail session outline run_01J…
pinrail session show run_01J… --stage 2 --only replies,notes
pinrail send run_01J… "Now add the tests" --wait
pinrail send tests "Run the full suite"
pinrail output run_01J… --wait-for "test result" --timeout 300
pinrail attach run_01J…
pinrail stop run_01J…
pinrail resume tests --task "Add the missing test" --wait
```

| Command | What it does |
|---|---|
| `pinrail agents` | Lists the agents connected to Pinrail in Settings › Agents that it can start: the name that `start` takes, the agent's name, and its version or whether it is installed. `--refresh` looks for the agents' programs again, as after you install one. |
| `pinrail start <agent>` | Starts an agent in a folder, the current one unless `--folder` names another, and prints its run and its session. `--chat` starts a [chat](/docs/using/sessions/#start-a-chat-without-a-folder) instead, a session without a folder of yours or a repository. `--host` starts it on a remote host, by the name or id that the host has in Settings › Hosts, and `--folder` is then a folder on that host. Quote a folder that starts with `~`, so that it means the home folder there. `--task` gives its first prompt, and `--name` gives the session a name, as renaming it in the app does. `--handle` gives the session a handle, such as `tests`, which your agent can use in place of the run in `send`, `session`, `output` and `stop`. A handle is lowercase letters, digits, `-` and `_`. It never changes, and it must differ from the handles of the other sessions that your agent is running. The other agents that your agent starts can use the handle too, in `send` and `session`, unless `--private` is given. For each of them, the handle `parent` names your agent's session. Only the agent that started a session can use its handle in `output`, `stop` and `resume`. `--wait` waits until the agent has worked on its first prompt, as `session wait` does, and takes the same `--until` and `--timeout`. `--attach` attaches this terminal once the agent has started, and arguments after `--` go to the agent. The agent keeps running when the command ends, and when the app quits. |
| `pinrail runs` | Lists the agents Pinrail started, latest first, each with its folder and, for one on a remote host, the host's name. `--live` keeps those that still run. `--mine` lists the sessions that your agent's session started instead, each with its handle, state, stage, last status and latest run. The state is bold when the session waits for you or has stopped. `--all` adds the earlier runs of each session. |
| `pinrail sessions` | Lists the agents' sessions that Pinrail knows about, latest first, with their state and what each last reported. `--agent`, `--repo`, `--search` and `--state` narrow the list. |
| `pinrail session show <target>` | Prints a session: its agent, state and place, how the agent exited if it is not running, its current stage and last status, the questions and reviews waiting on you, and the notes of its latest stage. The target is a run, such as `run_01J…`, a session, such as `ses_01J…`, an agent and its session, such as `codex/ses_01J…`, or a handle: that of a session your agent started, that of another session with the same parent, or `parent` for the session that started your agent's. |
| `pinrail session wait <target>` | Waits until the session is finished or idle, needs you, or has stopped, then prints it as `session show` does. `--until` names other states, separated by commas, among `needs_you`, `finished`, `working`, `idle`, `stopped` and `unknown`. A session already in one of them is printed at once. A session whose agent has exited counts as `stopped`, also while the app still shows it as Finished. The command exits with `4` when `--timeout` runs out. |
| `pinrail session wait --mine --news` | Waits for news of any session that your agent's session started, and prints it: a stage that ended, a note, a question or a review that waits for you, a turn that ended, or an agent that exited. Each piece of news is printed once, and news that came since the last wait is printed at once. To wait for some sessions only, name them, as in `pinrail session wait api web --news`. The news of a session that your agent did not start counts from the first wait on it. The command exits with `4` when `--timeout` runs out, and ends at once when none of the agents is running. |
| `pinrail session outline <target>` | Prints the session's stages, one a line: the number, the name, whether it is done, open or ended by the next stage, when it started and how long it took, its last status, and how many prompts, notes, questions, reviews, messages and comments it holds. What came before the first stage is stage 0. |
| `pinrail session show <target> --stage <stages>` | Prints the thread of the chosen stages, oldest first: each prompt and reply, the statuses and notes, the questions and reviews, the messages and the comments on work items. `--stage` takes a stage such as `3`, a range such as `2-4`, `last`, or several separated by commas, such as `1,3-5`. `--only` keeps some kinds of entries, separated by commas, among `prompts`, `replies`, `statuses`, `notes`, `questions`, `reviews`, `messages` and `comments`. |
| `pinrail send <target> <text>` | Sends the session a message, as you do from its thread. The message is typed into the agent's terminal once the agent is idle, or handed to it with its next `pinrail status`. `-` reads the message from stdin. The command prints the message's number, and whether the agent received the message or why it waits. With `--wait`, the command waits as `session wait` does, once the agent has received the message, and takes the same `--until` and `--timeout`. |
| `pinrail send --to <targets> <text>` | Sends the message to several sessions, separated by commas, as in `pinrail send --to api,web "…"`. `--mine` in place of `--to` sends it to every running session that your agent's session started. The command prints the state of each message, and exits with `1` when one did not. |
| `pinrail message show <number>` | Prints a message sent with `pinrail send`: whether the agent received it, it waits or it was withdrawn, with the times, and its text. |
| `pinrail message withdraw <number>` | Withdraws a message that the agent has not received yet, so that it never does. An agent can withdraw only the messages that its own session sent. |
| `pinrail output <run>` | Prints the last lines the agent's terminal showed: 20, or as many as `--lines` says, up to 500. A long line that the terminal wrapped is printed as one line. With `--wait-for <text>`, it waits until the output contains the text. It exits with `4` when `--timeout` runs out, 60 seconds unless you set it, and with `1` when the agent has exited without showing the text. |
| `pinrail attach <run or session>` | Draws the agent's screen in this terminal. You watch until you press a key, which takes control: your keys then go to the agent, and its terminal takes this one's size. <kbd>Ctrl+&#92;</kbd> and then <kbd>d</kbd> detaches, and the agent keeps running. |
| `pinrail stop <run>` | Stops the agent, after giving it 2 seconds to exit. `--force` stops it at once. |
| `pinrail resume <target>` | Resumes a stopped session in a new run, as Resume in the app does, and prints the run. The agent continues its conversation, and the session keeps its thread and its handle. Messages sent to the session while it was stopped are delivered once it runs. `--task` sends a message once it has resumed, and `--wait` then waits as `send --wait` does. `--folder` names the folder to resume it in when the one it worked in is gone, and `--attach` attaches this terminal. |
| `pinrail archive <target>` | Archives a session, as **Archive** in the app does: it leaves the sidebar and the Sessions page, and Pinrail stops its agent. The sessions it started are archived too. Nothing is deleted. An agent can archive only the sessions that it started. |
| `pinrail unarchive <target>` | Brings an archived session back. Its agent stays stopped until you resume the session, and the sessions it started stay archived. An agent can unarchive only the sessions that it started. |
| `pinrail host status` | Prints the terminal host's state and its terminals as JSON, for diagnosis. |

:::caution[These commands act as you]
Starting, stopping, archiving and reading an agent are things only you do in the app, so every command here except `agents`, `sessions`, `session show`, `session outline` and `session wait` needs the app's token. They work only while the setting [`runtime.cli_control`](/docs/reference/settings/) is on, and their error says so when it is off. With the setting on, any program that you run, including an agent, can act as you. See [Who can act as you](/docs/concepts/trust/#who-can-act-as-you).
:::

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Done. For `wait` and `submit --wait`: the review was decided. |
| `1` | Error: bad arguments, the app could not be reached, a file could not be read or written, or the app failed on its side. `wait` and `submit --wait` keep waiting through an error inside the app until it answers again. |
| `2` | The app refused the request, for example a payload the plugin's schema rejects, or a folder that `plugins check` would not install. Why is on stderr. It lists each refused field with its reason, or, with `--json`, gives the app's JSON answer. |
| `3` | The review was withdrawn by the agent, or expired, before anyone decided. |
| `4` | `--timeout` ran out. The review is still pending, the session is in none of the states that `session wait` waits for, or the agent's terminal has not shown the text that `output --wait-for` waits for. |
| `5` | The person discarded the review: stop the work it was gating, and do not ask again. |

:::caution[Exit code 5 means stop]
A discarded review has no decision, so `--decision-out` writes nothing. The printed review says who discarded it and why. Stop the work, report the reason, and do not retry or submit a new round.
:::

## Output

Markdown is the default, because an agent reads it: the title, where the review came from, who decided and when, a tally, your note, then the decision, each plugin rendering its decision in a way that suits it. Every other command prints markdown too: a listing a line per review, a plugin's description, what a plugin command did.

JSON is for a script or a tool that processes the result rather than reads it: the whole review with the decision attached, to read with `jq` or anything else.

| Set | Effect |
|---|---|
| `--json` | JSON instead of markdown. |
| `PINRAIL_JSON=1` | JSON for every command in this environment, such as a CI job. |
| `--pretty` | Indented JSON; with `--json`. |
| `--verbose`, `-v` | Also say on stderr what happened along the way: the origin read from git, the server started, the files uploaded. `PINRAIL_VERBOSE=1` sets it for every command. |

`--decision-out` always writes JSON.

## Every command

| Command | What it does |
|---|---|
| `pinrail ask <question>` | Ask the person one or more questions, wait for the answers and print them. See [Asking questions](#asking-questions). |
| `pinrail status <text>` | Say what the agent is doing in its session's thread, and receive the person's messages: `--start` for a new stage of work, which names the session, `--done` when it has finished, and `--note` for a message in Markdown, with files. See [Reporting progress](#reporting-progress). |
| `pinrail feedback <subject>` | Report a problem with Pinrail, or an idea for it, to the Pinrail team. See [Reporting a problem with Pinrail](#reporting-a-problem-with-pinrail). |
| `pinrail submit <plugin>` | Submit a review. |
| `pinrail items <command>` | Add, take, change and close [work items](/docs/using/work-items/): `add`, `list`, `search`, `next`, `show`, `edit`, `comment` and `done`. See [Work items](#work-items). |
| `pinrail agents`, `start`, `runs`, `output`, `attach`, `stop`, `host status` | List the agents Pinrail can start, and start, list, read, attach to and stop the agents Pinrail runs. See [Running agents](#running-agents). |
| `pinrail hook <agent> <event>` | Reports what an agent's hook says about its session. The hooks that Pinrail installs when you connect an agent run it, and you never need to. |
| `pinrail wait <id>` | Block until a review leaves pending, then print it. |
| `pinrail show <id>` | Print a review with its payload and decision. `--decision` prints only the status, the decision's data and the person's note, as JSON. |
| `pinrail list` | The pending reviews of the project you are in, newest first; `--all` for every review. Filter with `--status`, `--repo`, `--workflow`, `--ref`, `--plugin` and `--search`. `--mine` lists only the reviews and questions of the agents that your agent's session started, in every project. |
| `pinrail rounds <id>` | Every round of a review, oldest first. |
| `pinrail events <id>` | A review's event log. |
| `pinrail open <id> [--browser]` | Open a review in the app, or with `--browser` its [preview](/docs/building/writing/#see-it-in-a-browser), for building a plugin. |
| `pinrail attachments list <id>` | The files a review carries. |
| `pinrail attachments get <id> <name>` | Save a file a review carries. `-o` says where; it never overwrites without `--force`. |
| `pinrail decide <id>` | Record a decision from a script. The app is the usual way. |
| `pinrail withdraw <id>` | Take a pending review back. Its waiter exits 3. A review that has already ended is printed as it ended. |
| `pinrail discard <id>` | Discard a pending review. Its waiter exits 5. |
| `pinrail export <dir>` | Write every review as JSON files under a directory. |
| `pinrail serve` | Start the app's server if it is not running, and print its URL. |
| `pinrail plugins` | List installed plugins, as a table or with `--json` as data, and [install or remove](/docs/using/installing-plugins/) them. |
| `pinrail plugins new <name> [--template plain\|typescript\|react] [--playwright] [--link]` | A new plugin: manifest, schemas, a sample, and a view with the SDK's types. The plain view needs no build or npm; `typescript` (or `ts`) and `react` write a view built by Vite. `--playwright` adds a first test, and `--link` installs a plain plugin right away. See [Writing a plugin](/docs/building/writing/#create-the-folder). |
| `pinrail plugins check [dir]` | What the app would make of a plugin folder, installing nothing: why it would refuse it, and each feature it would drop. It also checks the plugin's recorded decisions in `fixtures/` (see [Building with a framework](/docs/building/frameworks/)). Exits 0 when the app would take the plugin and every recorded decision checks out, 2 when not. Build a plugin that has a build step first, so that its view is there. It needs no running app. |
| `pinrail plugins schema [manifest\|attachment]` | Prints one of the plugin SDK's JSON Schemas: the manifest's, which every `manifest.json` is checked against, or the attachment schema, which a payload schema copies for a field that names a file. It needs no running app. |
| `pinrail plugins describe <name>` | What an agent needs to ask with a plugin; `--payload-schema`, `--example` or `--decision-schema` for one part alone. See [Learning what to ask](#learning-what-to-ask). |
| `pinrail docs [path]` | The briefs for an agent: how to ask, and how to build a plugin. `--tree` lists them all. |

`pinrail <command> --help` lists every flag, and the [CLI reference](/docs/reference/cli/) has them all.

## Finding the app

The CLI talks to the server the Pinrail app runs on your machine, and finds it on its own, in this order:

1. `--url`, or `PINRAIL_URL` in the environment.
2. The `server.json` the running app writes into its data directory: `PINRAIL_DATA_DIR`, else `%LOCALAPPDATA%\dev.pinrail.desktop` on Windows, else `$XDG_DATA_HOME/pinrail`, else `~/.local/share/pinrail`.
3. `http://127.0.0.1:4747`, or the port in `PINRAIL_PORT`.

When nothing answers, `submit`, `serve`, `plugins`, `plugins describe` and `plugins new --link` can start a server for you, if you say how with `PINRAIL_SERVER_CMD`. The CLI runs the command with `sh -c`, or with `cmd /C` on Windows. The app runs its server without a window with `--headless`:

```sh
export PINRAIL_SERVER_CMD='/Applications/Pinrail.app/Contents/MacOS/Pinrail --headless'
```

A server started this way uses the same data directory as the app, and only one of them can have it open at a time. While the headless server runs, opening the app shows which process to stop first.

`submit --no-start` fails instead of starting one.

## Environment

| Variable | Used for |
|---|---|
| `PINRAIL_URL` | The server to talk to, ahead of anything the CLI finds. |
| `PINRAIL_DATA_DIR` | Where the running server's `server.json` and `server.log` are. |
| `PINRAIL_PORT` | The port to try when nothing is advertised. |
| `PINRAIL_SERVER_CMD` | How to start a server when none is running. |
| `PINRAIL_TIMEOUT` | How many seconds `wait` and `submit --wait` wait, when `--timeout` is not given. Set it once below your command time limit. |
| `PINRAIL_JSON` | `1` for JSON output from every command, as `--json` gives. |
| `PINRAIL_VERBOSE` | `1` for the notes that `--verbose` prints, from every command. |
| `PINRAIL_REQUESTED_BY` | Who is asking, shown on every review, ahead of the agent the command finds itself running under. |
