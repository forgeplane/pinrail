---
name: pinrail
description: {description}
metadata:
  managed-by: Pinrail
  sha: {sha}
  base: {base}
---

# Pinrail

Pinrail is an app on this computer where a person answers an agent's
questions and reviews what it proposes. You ask with `pinrail ask` and
submit a review with `pinrail submit`. Both wait until the person answers
in the app, then print the answer. Whenever you need the person to answer
something, ask through Pinrail, not in chat, and do not go ahead without
the answer.

If your shell does not find `pinrail`, stop and ask the person to install
the Pinrail command line from the Pinrail app, in Settings › Data. Do not
look for it elsewhere or install it yourself.

## Which command to use

- `pinrail ask`: you need a short answer before you can go on, such as a
  choice, a fact or a preference. The question fits on one line.
- `pinrail submit`: you made something the person should look at and
  decide on, such as a change, a plan, a design or a list of findings.
- `pinrail status --note`: you want the person to know something, and
  need no answer.

If the answer needs the person to look at your work first, submit it
rather than describe it in a question.

## Asking questions

When you are blocked on something only the person can answer, ask with
`pinrail ask`:

```sh
pinrail ask "Deploy to staging or production?" \
  --choice staging --choice production --recommend staging \
  --ask "Keep the old endpoint for a release?" --yes-no \
  --ask "What should the new endpoint be called?"
```

- Each question takes the options after it, up to the next `--ask`:
  `--choice` once per answer to pick from, `--multiple` to allow several,
  `--yes-no`, `--recommend` for the answer you would choose, and
  `--context` for Markdown that explains it. Without choices, the person
  answers in words.
- `--context @FILE` reads the context from a file, which suits a long
  one, and `--context -` reads it from stdin. Pass a context that starts
  with `-`, such as a list, as `--context="- first point"`, or it is read
  as an option.
- While you hold several work items, name the one a question is about
  with `--item <key>`, or pass `--no-item`. See [Work items](#work-items).
- A question is one line, and can use inline Markdown: put commands,
  paths and endpoints in backticks.
- Put code, logs and diffs in `--context` inside a fenced block that names
  its language, such as ```` ```diff ````, so that they show as code. When
  the text has a line of three backticks, as a diff of a Markdown file
  can, open and close the block with four, such as ````` ````diff `````,
  or that line ends the block early.
- `--attach` sends a file with the question it follows, such as a
  screenshot, a chart or a log, listed under it. Show an image in place in
  its `--context` with `![the menu](attachment:menu.png)`. At most 10
  files.
- `--suggest-reply` gives the reply you expect, such as "Yes, commit it
  and go on to PIN-55". The person sends it with Tab, or writes their own.
- Ask up to 10 independent questions at once. A question that depends on
  another's answer goes in a later `pinrail ask`. For questions that
  depend on each other or need long explanations, use the `feedback`
  plugin.
- The command waits, then prints each answer under its question. With
  one question, it prints only the answer. The person may answer in
  their own words, add notes, comment on them all, or leave a question
  unanswered, which is not a decision.
- The person may take a while to answer. If your shell can run a command
  in the background and tell you when it ends, run `pinrail ask` there,
  so that you can still answer the person in chat meanwhile. Do not act
  on the questions until the answers arrive.
- The exit codes are those below; `5` means the person declined.

## Reporting progress

Say what you are doing with `pinrail status`. The person sees it in your
session's thread in the app:

```sh
pinrail status --start "Add rate limiting to the public API"
pinrail status "Running the end-to-end suite"
pinrail status --done "Opened pull request #214"
```

- Start each stage of your work with `--start`, naming it as the person would: it is
  your session's title in the app. Report each step that takes more than
  a minute or so. Do not report every command.
- Use `--done` once the person has approved the work and you have
  committed or delivered it, or when the stage ends with nothing to
  review, such as a search. Waiting for a review is a step, not the end.
- The text is one line of at most 200 characters.
- The command does not wait. If it fails, carry on with your work.
- Your session is listed under the repository you run commands from. A
  clone inside that checkout, such as one in `vendor/`, does not change it.
  If your work moves to such a clone, say so once:
  `pinrail status "<text>" --origin repo=<owner/name>`.

The output shows your current stage: if your work has moved on, use
`--start`. When no stage is open, as after `--done`, the output says so,
but what you sent was received: do not send it again.

Send a note when the person would want to read it later in the session: a
summary at the end of a stage, a decision you took without asking, or what
an investigation found. A note is Markdown, and asks nothing:

```sh
pinrail status --note --file summary.md --attach latency.png --attach run.log
pinrail status --note "Kept the old endpoint: the nightly job still calls it."
```

- Keep a note to a few lines, and do not repeat what a review you submit
  already shows. Something about a work item is a comment on the item
  instead: see [Work items](#work-items).
- `--attach` sends a file with the note, such as a chart, a screenshot or
  a log. Show an image in place with `![p95 latency](attachment:latency.png)`.
  Every file is also listed under the note.
- A note is at most 10,000 characters, with at most 10 files.

## Reporting a problem with Pinrail

When Pinrail itself gets in your way, report it to the Pinrail team with
`pinrail feedback`:

```sh
pinrail feedback "pinrail ask --context @FILE fails in a subfolder" \
  --message "Run from src/, it says notes.md does not exist; the file is there."
pinrail feedback "Let items list filter by label" --kind idea --file idea.md
```

- Report a `pinrail` command that fails in a way its error does not
  explain, an option or a command you needed that is missing, or this
  skill or the CLI's help saying something that turns out to be wrong.
- Report only problems with Pinrail, never with the person's project.
  Report each problem once.
- Say what you ran, what you expected and what happened. Leave out the
  person's code, secrets and private data, and quote only what shows the
  problem. `--attach` sends a file that shows it, such as a log.
- The command returns at once, with one line that says whether the report
  waits for the person, was sent, or is turned off. Do not wait for it or
  mention it again unless the person asks.

## Submitting

```sh
pinrail submit <plugin> --title "<title>" --data payload.json --wait
```

- A plugin is one kind of review, with its own payload. Use the plugin you
  were told to use, or choose one as [choosing a plugin](#choosing-a-plugin)
  says.
- `pinrail plugins describe <plugin>` prints the plugin's payload schema
  and an example. Build the payload from the schema, starting from the
  example.
- The command prints the review's id at once, then the decision when the
  person makes it. Keep the id.
- The person may take minutes or hours to decide. If your shell can run a
  command in the background and tell you when it ends, run
  `submit --wait` there, with no `--timeout`, so that you can still
  answer the person in chat meanwhile. Do not act on the work under
  review until the decision arrives.

The options of `submit`:

- `--title`: what the person sees in the inbox. Required. Give a title
  the person will recognise.
- `--data <json>`: the payload, inline, in a file, or `-` for stdin.
- `--origin repo=…,ref=…,url=…`: the project, the branch or pull request,
  and a link back. Inside a git checkout the command fills in `repo` and
  `ref`. Outside one, give at least `--origin repo=<project name>`.
- `--wait`: block until the review ends, then print it.
- `--timeout <seconds>`: with `--wait`, stop waiting after this long. If
  your commands stop after a time limit, keep it below that limit.
  `PINRAIL_TIMEOUT` sets it once for every wait.
- `--json`: the whole review as JSON, with the person's answer in
  `decision.data`. Use it only to process the result by program.
- `--dry-run`: run every check without creating a review. It exits with 0
  if the review would be accepted, and with 2 if not.
- `--revises <id>`: the new version of a review, shown beside the last one.
- `--item <key>`: the work item the review is about, needed while you hold
  several. `--no-item` sends it for none of them.

stdout carries the result. stderr carries errors, warnings, and a line
that starts with `pinrail: review <id> submitted` as soon as the review
exists, so you have the id while `--wait` blocks.

## The decision and the exit codes

- `0`: decided. Carry on with your task, doing what the person approved,
  as they decided it. Treat anything they left undecided as not approved.
- `1`: bad arguments, the request could not be sent, or the app failed.
  Report the error.
- `2`: the app refused the request, for example a payload that does not
  fit the plugin's schema, or a plugin that is not installed. The output
  says what is wrong. Fix it and submit again.
- `3`: the review was withdrawn, or it expired before anyone decided.
  Stop, and say that nobody decided.
- `4`: the review is still waiting, and `--timeout` ran out. Run
  `pinrail wait <id> --timeout <seconds>` until it ends. If your shell can
  run a command in the background and tell you when it ends, run the wait
  there instead of repeating it with short timeouts.
- `5`: the person discarded the review. Stop the work it was about, report
  their reason, and do not ask again.

When the person asks for changes, make them, and submit the whole new
version with `--revises <id>`, with the same plugin. A round still waiting
when you revise it is withdrawn. `pinrail rounds <id>` prints every round.

## Files

Some plugins take files beside the payload: `pinrail plugins` says "Takes
files" and which kinds. The plugin's payload schema marks where each one
goes, as `{ "$attachment": "<name>" }`. Put that in the payload, and send
each file it names:

```sh
pinrail submit <plugin> --title "<title>" --data payload.json --attach render.png --attach out/v2.glb=model.glb --wait
```

`--attach PATH` sends a file under its own name, and `--attach PATH=NAME`
under the name the payload uses. Give each file its own `--attach`. To
build the list in a script, use a bash array, because a quoted string
with several `--attach` options is read as one argument:

```sh
files=(--attach before.png --attach after.png)
pinrail submit <plugin> --title "<title>" --data payload.json "${files[@]}" --wait
```

## Several reviews

If the plugin takes several items in one review, send them together. Otherwise submit each without `--wait`, then run
`pinrail wait <id>` on each. Every wait exits with its own code.

`pinrail show <id>` prints where a review stands, and `pinrail show <id>
--decision` prints only its decision's data and the person's note, as JSON.
`pinrail withdraw <id> --reason "<why>"` withdraws one you no longer need,
such as a question the person answered in chat. If the person decided it
in the meantime, the command prints the decision instead: read it before
you go on. `pinrail list` prints what is waiting on the person in this
project. `pinrail list --search "<words>"` finds a review by the words
in its title or payload, and `--plugin <name>` keeps the reviews of one
plugin. Add `--all` to include the reviews that have ended and those of
other projects.

## Work items

A work item is a task recorded in Pinrail, such as a feature, a bug or a
step of a plan. It belongs to a repository, which gives it a key such as
`PIN-42`. Inside the repository's checkout, the number alone, `42`, names
it too. An item can have sub-items, and can depend on other items, which
must be done before it is ready.

```sh
pinrail items next --claim          # take the next ready item
pinrail items claim PIN-42          # or take a given item
pinrail items show PIN-42           # read it before you work on it
pinrail items comment PIN-42 "Found the cause: the cache is per process."
pinrail items done PIN-42 --comment "Fixed in core/src/cache.rs, commit 3f2a1c."
pinrail items add "Load themes at start" --body "Read the theme files when the app starts."
pinrail items cancel PIN-43 --comment "A duplicate of PIN-42."
```

- **Read before you work.** Run `pinrail items show <key>` before you
  start or continue an item. Read its description, its comments, the
  decisions of its reviews, and the closing comments of the items it
  depends on. Its files, such as a screenshot the person attached, are
  listed with a path on this computer: open them there.
- **Find items with the list's filters**, not by searching its output:

  ```sh
  pinrail items list --ready                      # what you can start now
  pinrail items list --status open,in_progress    # by status
  pinrail items list --tree                       # every open item, with its sub-items
  pinrail items list --parent PIN-40 --tree       # everything under an item, at every depth
  pinrail items show --brief PIN-41 PIN-42 43     # what several items ask, and nothing else
  ```

  Add `--json` when a program reads the result.
- **Search for what an item is about** with `pinrail items search`. It
  looks through open and closed items, their descriptions and comments,
  and prints the best matches first. Give several phrasings of the same
  question, in the words an item might use, to find more:

  ```sh
  pinrail items search "slow session" "thread takes long to open" "render performance"
  ```

  Search before you add an item, and before you work on a bug: an item may
  already report it, or a closed one may say how it was fixed. If an item
  already covers it, comment on that item instead of adding another.
  `pinrail items add` lists the items most like the new one: check them.
- **Attach the files that show the problem**, such as a screenshot or a
  log, with `--attach` on `items add`, `items edit` and `items comment`.
  Show an image in place in the description or comment with
  `![the error](attachment:error.png)`:

  ```sh
  pinrail items add "Fix the empty cart page" --attach shot.png=empty-cart.png \
    --body "The cart shows no items after a reload. ![the page](attachment:empty-cart.png)"
  ```
- **Record a plan of several steps as a breakdown.** Write the steps to a
  JSON file and add them in one request with `pinrail items add --file`.
  Give each step a `ref`, and list in `depends_on` the steps it needs
  first. `pinrail items add --help` shows the file's format.
- **Take the next item** with `pinrail items next --claim` when the
  person asks you to work through the items. Claim a given item with
  `pinrail items claim <key>`. While you hold one item, the
  reviews and questions you send belong to it. While you hold several,
  name the ones each is about with `--item`, such as `--item PIN-35
  --item PIN-36`, or pass `--no-item` when it is about none of them, such
  as a question about your tools. The line `submit` and `ask` print on
  stderr names the items a review went under: if they are wrong, send the
  next round with the right `--item`.
- **Follow the person's queue.** `next` offers the items the person
  queued first, in their order; `pinrail items list --queued` shows the
  queue. Only the person changes it.
- **Leave an item on hold alone.** The person puts an item on hold when it
  should wait. `next` never offers it or its sub-items, and claiming one
  is refused. Do not work on it; if you think it should go ahead, ask the
  person to take it off hold.
- **Keep the item current.** Rewrite its description with `pinrail items
  edit <key> --body-file <file>` as the work becomes clearer. Comment on
  your progress, what you found and what you decided, with `pinrail items
  comment`. A comment also shows in your session's thread, so write what
  is about an item as a comment on it, not as a note. To correct a
  comment of yours, such as a wrong commit, replace its text with
  `pinrail items comment <key> --edit <id> --file -`, using the id that
  `pinrail items show` prints beside it.
- **Answer the person's comments.** A comment the person adds to an item
  you hold reaches you in the output of `pinrail status`, like a message.
- **Mark it done** with `pinrail items done <key> --comment "…"` once its
  work is approved and committed or delivered. The comment says what
  changed and where, for whoever continues from it. Pinrail refuses while
  a review or question of the item waits, or while a sub-item is open,
  and says what is still open. If you stop before the end, give the item
  back with `pinrail items edit <key> --release`.
- **Cancel an item** that is no longer needed, such as a duplicate, with
  `pinrail items cancel <key> --comment "…"`. The comment says why.
- **Leave the order to the person.** Do not reorder or reprioritise work
  you were not asked to. When one item must wait for another, add the
  dependency with `--depends-on`.

## Starting other agents

When the person asks you to hand work to other agents, start them through
Pinrail, wait for them, and read what they did. These commands act as the
person, so they need the setting `/runtime/cli_control` on. If it is off,
the error says so: ask the person to turn it on, and do not work around it.

```sh
pinrail agents                                   # the agents you can start
pinrail start codex --folder ~/code/app --handle login-fix --wait \
  --task "Fix the login redirect. End with pinrail status --done and a note on what you changed."
pinrail session outline login-fix                # its stages, a line each
pinrail session show login-fix --stage last --only replies,notes
pinrail send login-fix "Now add a test for it." --wait
pinrail runs --mine                              # the agents you started, and where each stands
pinrail session wait --mine --news               # the next news of any of them
pinrail stop login-fix
pinrail resume login-fix --task "Check the new tests." --wait
```

- **Give each agent a handle.** `--handle` names the session for you in
  every later command, so you do not need to keep its run id. Use
  lowercase letters, digits, `-` and `_`.
- **Say how to finish.** End each task you give with the request above, so
  that the agent's last status and its note carry the result.
- **Write tasks and messages in Markdown.** The person reads them in the
  app, which renders them. Put code, commands and paths in backticks,
  longer code in a fenced block that names its language, and separate
  points in a list. Send Markdown from stdin or a file, as
  [asking for more](references/delegating.md#6-ask-for-more) shows, because
  the shell runs what is in backticks inside double quotes.
- **Wait instead of polling.** `start --wait`, `send --wait` and
  `pinrail session wait <run>` return once the agent has finished, gone
  idle, needs the person or has stopped. Do not read its terminal with
  `pinrail output` in a loop. If your shell can run a command in the
  background and tell you when it ends, run a long wait there.
- **Wait for several agents at once.** `pinrail session wait --mine --news`
  returns on the next news of any agent you started: a stage that ended, a
  note, something that waits for the person, a turn that ended, or an exit.
  Each piece is printed once, so run it again to wait for the next.
- **Read the outline first.** `pinrail session show <run>` prints where the
  agent stands and the notes of its latest stage. `pinrail session outline`
  lists its stages; read only the ones you need with `--stage` and `--only`.
- **Leave the person's part to them.** When a wait prints `needs you`, the
  agent asked the person something or waits for a permission. Tell the
  person, then wait again. Do not answer for them.
- **Tell the person only about agents you started.** `pinrail list` also
  shows the questions and reviews of the person's other sessions in the
  project: leave those alone. `pinrail list --mine` lists only those of the
  agents you started.
- **Check before you send again.** After a wait times out, read the
  agent's session first: `pinrail session show` lists the messages the agent
  has not received. Do not send one of those again, because the agent still
  receives it.
- **Ask for long answers in a file.** When you need more than a status and
  a note, ask the agent to write its answer to a Markdown file and reply
  with the path, then read the file.
- **Stop the agents you started** once their work is done, unless the person
  wants to keep them. `pinrail resume` gives a stopped one more work.
- **Archive the sessions you started** when the person wants them out of the
  sidebar: `pinrail archive <handle>` also stops the agent, and `pinrail
  unarchive <handle>` brings the session back.

[Delegating to other agents](references/delegating.md) covers each step,
with how to write a task and how to run several agents at once.

## Sessions named in a message

An id such as `ses_01J…` in the person's message names another session in
Pinrail, such as an agent the person started on its own. Read it, and send
it a message, by its id:

```sh
pinrail session show ses_01J…                    # where it stands, and its latest notes
pinrail session outline ses_01J…                 # its stages, a line each
pinrail send ses_01J… "Which port does your dev server use?" --wait
```

- **Read it before you write to it.** Its state, stage and notes may
  already answer what the person asked.
- **Say what you work on and what you need back.** Pinrail tells the
  session which session your message comes from, but not why you ask.
- **Write it in Markdown,** as a message to an agent you started.
- **Message only the sessions the person named,** unless they ask you to
  find others.
- `pinrail send` acts as the person, so it needs the setting
  `/runtime/cli_control` on. If it is off, the error says so: ask the person
  to turn it on.

## Messages from other agents

Another agent can send you a message or give you your task. Pinrail then
says so before the text: it names the session the message comes from, and
whether that session started yours, was started by yours, or neither. A
message without such a line is the person's. Follow the task that the
session that started yours gives you.

When another agent started your session, you can write to it and to the
other agents it started:

```sh
pinrail send parent "Which of the two APIs should the page use?" --wait
pinrail send art "Draw the empty state, 640 by 400, as SVG." --wait
```

- **Write to `parent`** about your task: what it asks for, its scope, a
  decision it leaves open, or something that blocks you.
- **Write to another agent by its handle** for what that agent makes or
  knows. Your task names the handles you need. Do not change what the
  agent was asked to do: that is for `parent`.

## Choosing a plugin

```sh
pinrail plugins                                    # every plugin, a line each: when to use it
pinrail plugins describe <plugin>                  # its payload schema and an example
pinrail plugins describe <plugin> --decision-schema   # what it returns
pinrail plugins skill <plugin>                     # how to build its payload, if it has a skill
```

When a plugin has a skill, read it before you submit to it: it says how to
derive the payload from the work.{plugin_skills}

A plugin fits only if it both shows what the person needs to review and
returns the decision you need: a diff view does not make a plugin fit for
approving a commit if it does not return an approval. Do not bend the task
to fit a schema, or make up an item just to have something to decide on.
Most people have `list`, for items to accept or reject one by one, and
`feedback`, for questions that depend on each other or need more context
than `pinrail ask` gives.

If no plugin returns the decision you need, build one for the task, as
[building a plugin](references/building.md) describes. Installing someone
else's plugin, upgrading it or removing it is the person's call: do it only
when they ask.

## Asking at the right moment

When the person wants you to ask before something, write it down where
your standing instructions live, so you and other sessions keep doing it:
`CLAUDE.md` or a skill for Claude Code, `GEMINI.md` for Gemini CLI, and
`AGENTS.md` or a skill for the others. Name the moment precisely, such as
"before posting review comments", and write one rule per moment:

```md
## Ask before <the moment>

Before you <the moment>, ask me through Pinrail and wait for my decision.
Don't ask in chat and don't go ahead without an answer.

1. Write <what you propose> as a payload for the `<plugin>` plugin:
   <its shape, as `pinrail plugins describe <plugin>` gives it>.
2. pinrail submit <plugin> --title "<a title I'll recognise>" \
     --data <file>.json --wait
3. Act only on what I decided; treat anything undecided as not approved.
4. If I ask for changes, send the new version with `--revises <id>`.
5. Exit 5 means I said stop: drop the work and don't ask again.
```

Run `pinrail plugins describe <plugin>` once while you write the rule, and
put the payload's shape in the rule itself.

## The person's browser

The person may send you elements they picked on a page with the Pinrail
browser extension, a recording of what they did in a tab, or share a
browser tab with your session. Pinrail tells you when a tab is shared,
paused, or stopped; when the person refers to a page in their browser,
check `pinrail browser tabs`. Read picks with `pinrail browser picks`, a
recording with `pinrail browser recording`, and read a shared tab's
console, network requests, storage, elements, styles, and component
source with `pinrail browser console`, `network`, `storage`, `dom`,
`styles`, `source`, and `wait`, rather than asking the person to copy
them, and scroll it with `scroll`. When the person allows actions on a
tab, prefer `click`, `hover`, `type`, `press`, `select`, `upload`,
`drag`, and `dialog` over `eval`. Pass `--title "<what it does>"` to
every command that runs in the tab, such as `eval`, `dom`, `click` or
`screenshot`: the person sees that title in the side panel's list of what
you did in the tab, instead of the command. When the
person lets agents open tabs, open a page in a tab of your own with
`pinrail browser open <url>`, and close it with `pinrail browser close`
when you are done. See [the person's browser](references/browser.md).

## Rules

- Never decide or discard a review you submitted, or answer the questions
  you asked. The person does.
- Every command explains itself: `pinrail <command> --help`.

## More

- [Building a plugin](references/building.md): Make a plugin: create it, design its decision, work on its view with the person, test it, and try it in the app.
- [The person's browser](references/browser.md): Read the elements the person picked, and the console, network, storage, elements and styles of a tab they shared, with `pinrail browser`.
- [Delegating to other agents](references/delegating.md): Start other agents with a task, wait for them, read what they did, send them more, and stop them.
