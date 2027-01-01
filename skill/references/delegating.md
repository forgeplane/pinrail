# Delegating to other agents

When the person asks you to hand work to other agents, you can start them
through Pinrail, give them their tasks, wait for them, read what they did,
and stop them. Each agent you start runs in a session of its own, which
the person sees in the app under your session.

These commands act as the person, so they need the setting
`/runtime/cli_control` on. If it is off, the error says so: ask the person
to turn it on, and do not work around it.

## 1. Choose an agent

```sh
pinrail agents
```

The command lists the agents Pinrail can start, with their versions. Use
the agent the person named. When they named none, choose one from the list
and say which in your next status.

## 2. Write the task

The task is the first prompt the agent receives. Write it so that the
agent can do the work without asking you anything:

- Say what to do, in which folder, and what not to touch.
- Say what counts as done, such as "the tests pass".
- Ask the agent to end with `pinrail status --done` and a note that says
  what it changed and what it found. Its last status and that note are
  what you read when it has finished.
- Write it in Markdown, which the app renders for the person. Put code,
  commands and paths in backticks, and separate points in a list.

For example, in a file `task.md`:

```markdown
Fix the login redirect in `src/auth`.

- Do not change the public API.
- Run the auth tests.
- When they pass, end with `pinrail status --done "Fixed the login redirect"`
  and a note that lists the files you changed and why.
```

Pass it with `--task "$(cat task.md)"`. Do not type Markdown between double
quotes: the shell runs what is in backticks as a command.

## 3. Start the agent

```sh
pinrail start codex --folder ~/code/app --handle login-fix --name "Login fix" --task "<the task>" --wait
```

- `--folder` is where the agent works. `--name` names its session in the
  app.
- `--chat`, in place of `--folder`, starts a session for a question or a
  throwaway task that belongs to no repository. Pinrail makes a folder for
  it.
- `--host` starts the agent on a server, by its name in Settings › Hosts.
  `--folder` is then a folder on the server: quote one that starts with
  `~`, as in `--host build --folder '~/code/app'`.
- `--handle` gives the session a handle, which you use in place of its run
  id in `pinrail send`, `pinrail session`, `pinrail output` and
  `pinrail stop`. A handle is lowercase letters, digits, `-` and `_`, such
  as `login-fix`. It never changes, and each agent you are running needs
  its own.
- The agents you start can write to each other by these handles, and to you
  as `parent`. When one needs something from another, name the other's
  handle in its task and say what it provides. Pass `--private` with
  `--handle` to keep an agent's handle from the others.
- A session the person named in a message, such as `ses_01J…`, takes its
  id in place of a handle in `pinrail send` and `pinrail session`.
- `--wait` waits until the agent has worked on its task and is finished,
  idle, needs the person or has stopped, then prints its session as
  `pinrail session show` does.
- The command prints the run's id, such as `run_01J…`. Without a handle,
  keep the id: every other command names the agent by it.

To run several agents at once, start each without `--wait`, then wait for
news of any of them:

```sh
pinrail start codex --folder ~/code/api --handle api --task "<the task>"
pinrail start claude-code --folder ~/code/web --handle web --task "<the task>"
pinrail session wait --mine --news
```

- News is a stage that ended, a note, a question or a review that waits for
  the person, a turn that ended, or an agent that exited. The command prints
  it under the agent it is about.
- Each piece is printed once. Run the command again after you have acted on
  what it printed: news that came meanwhile is printed at once.
- `--mine` covers every agent you started, also those you start while it
  waits. To hear of some of them, name them:
  `pinrail session wait api web --news`.
- When none of the agents is running and there is no news, the command says
  so and ends.

## 4. Wait for it

```sh
pinrail session wait login-fix --timeout 900
```

- The command returns once the agent is finished, idle, needs the person
  or has stopped, and prints its session. With `--timeout`, it exits with
  4 when the time runs out: run it again to keep waiting.
- Wait instead of polling. Do not read the agent's terminal with
  `pinrail output` in a loop. If your shell can run a command in the
  background and tell you when it ends, run a long wait there.
- When the session prints `needs you`, the agent asked the person a
  question or waits for a permission. Tell the person, then wait again. Do
  not answer for them.
- Tell the person only about agents you started. To see what those agents
  are waiting for, run `pinrail list --mine`. Without `--mine`, `pinrail
  list` also shows the questions and reviews of the person's other sessions
  in the project: leave those alone.
- After a timeout, read the session before you send the agent anything
  again. Send a message again only when the session shows that the agent
  did not receive it, never on the chance that it did not.

## 5. Read what it did

```sh
pinrail session show login-fix
pinrail session outline login-fix
pinrail session show login-fix --stage last --only replies,notes
```

- `pinrail session show` prints where the agent stands, what waits on the
  person, and the notes of its latest stage. This is often enough.
- `pinrail session outline` lists the agent's stages, one a line. Read
  only the stages you need with `--stage`, and only the kinds of entries
  you need with `--only`.
- Check the result yourself before you report it: read the files the
  agent changed, or run the tests it ran.
- When you need a longer answer than a status and a note hold, such as a
  report or a list of findings, ask the agent to write it to a Markdown
  file and reply with the file's path, then read the file. Do not piece it
  together from `pinrail output`, which shows only the terminal's last
  lines.

## 6. Ask for more

```sh
pinrail send login-fix "Now add a test for the redirect." --wait
```

Write a longer message in Markdown too, and send it from stdin. The quotes
around `EOF` keep the shell from running what is in backticks:

```sh
pinrail send login-fix - --wait <<'EOF'
Two changes to the redirect:

1. `safeRedirect()` accepts `//evil.example`. Refuse it.
2. Add a test for a missing `next` parameter.
EOF
```

The agent receives the message as its next prompt, after a line that says it
comes from your session and not from the person. With `--wait`, the
command waits until the agent has acted on it, as `start --wait` does.

Without `--wait`, the command prints the message's number, and whether the
agent received it or why it waits. Use the number to read that again, or to
withdraw a message that still waits:

```sh
pinrail message show 1575
pinrail message withdraw 1575
```

`pinrail session show <run>` lists the messages that an agent has not
received.

Send the same message to several agents at once with `--to`, or to every
running agent you started with `--mine`:

```sh
pinrail send --to api,web "The API moved to port 4000."
pinrail send --mine "Finish the task you are on, commit it, then pause."
```

The command prints whether each agent got the message. To wait for them,
run `pinrail session wait --mine --news`.

The person can write to an agent you started. Your next `pinrail status`
then prints what they wrote. Take it into account in your plan, and do not
send it to that agent again.

## 7. Stop the agents you started

```sh
pinrail runs --mine
pinrail stop login-fix
```

`pinrail runs --mine` lists the sessions you started, each with its handle,
state, stage and last status: use it also to answer how the work stands.
Stop each agent once its work is done, unless the person
wants to keep it.

To give a stopped agent more work later, resume its session instead of
starting a new one. The agent keeps its conversation, and the session
keeps its handle:

```sh
pinrail resume login-fix --task "Review the fixes since your last pass." --wait
```

When the person wants the sessions you started out of the sidebar, archive
each one that is done:

```sh
pinrail archive login-fix
pinrail unarchive login-fix
```

- `pinrail archive` also stops the agent, and archives the sessions that
  agent started. Nothing is deleted.
- `pinrail unarchive` brings the session back. Its agent stays stopped until
  you resume it.
- You can archive and unarchive only the sessions you started.
- `pinrail runs --mine` still lists the archived ones, marked `archived`.

## What the person sees

The person sees all of this in the app. Each session you start appears
under yours in the sidebar, and its thread says that your session started
it. Your thread shows a line for each session you start, each message you
send one, and each you stop. The person can open any of these sessions,
read its thread, and answer its questions there.
