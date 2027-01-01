# Changelog

All notable changes to the Pinrail app are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
A version is `major.minor.patch`. A minor release, such as 0.9.0, brings
important updates or a change that is not compatible with the version before.
A patch release, such as 0.8.1, brings fixes and small additions.
A minor release starts with its highlights, and the changes of each release are
grouped by kind.
An _Unreleased_ section is added while changes wait for a release, and takes
the version's name and date when it is tagged.

The `pinrail` command ships inside the app and carries the app's version.

## [0.9.2] - 2027-01-01

### Added

- Install the browser extension in Firefox 140 and later. Agents can read a
  shared tab and act on it, but full capture and some commands need Chrome. See
  the [docs](https://pinrail.dev/docs/browser/#firefox).
- Show which browser a shared tab is in, in the prompt that an agent receives
  and in `pinrail browser tabs`. Update the skill in Settings › Agents, which
  now lists what does not work in Firefox.
- Attach files to a page with `pinrail browser upload` in Firefox, and from an
  agent on a remote host.
- Start a chat, a session without a folder or a repository, with **No folder**
  in the New session page's folder picker or with `pinrail start <agent>
  --chat`, on this computer or on a remote host. Chats have their own section in
  the sidebar and their own group on the Sessions page. See the
  [docs](https://pinrail.dev/docs/using/sessions/#start-a-chat-without-a-folder).
- Move a chat to a repository with **Move to a repository…** in the session's
  menu. See the
  [docs](https://pinrail.dev/docs/using/sessions/#move-a-chat-to-a-repository).
- Show the names of the repositories merged into a repository in **Settings ›
  Projects**. **Stop using the name** in the repository's menu sends new work
  under that name to a repository of its own again. See the
  [docs](https://pinrail.dev/docs/using/projects/).
- Open the changelog from the **Help** menu.

### Changed

- Size a terminal to the browser's side panel as soon as you open it there. Click
  it in the app to size it to the app again.
- Show how many projects and repositories each workspace has, in its tab in
  **Settings › Projects**.
- Filter the folders of a new session by repository name as well as by path.
- Show pinned sessions in a section of their own in the sidebar, above the
  repositories. Click its heading to collapse it.

### Fixed

- Take the keyboard when you click the empty space beside a terminal's text.
- Open the New session page with ⌘N while the keyboard is in a review's view on
  macOS.
- Run the app's shortcuts, such as Ctrl+N and Ctrl+K, while the keyboard is in a
  review's view on Windows.
- Keep a session in the repository you merged its repository into, when its agent
  still uses the old name. If a session moved back, merge the old repository
  again.
- Keep a repository in its workspace when you merge another repository into it.
- Use the latest files of a linked plugin when several requests read it at once.

### Security

- Update the `zbus` and `zvariant` crates for RUSTSEC-2026-0752 and
  RUSTSEC-2026-0741. The app uses them on Linux, for notifications among
  others.

## [0.9.1] - 2026-12-29

### Added

- Choose the host in the menu beside **Start** in a work item's panel and
  beside **Add and start**, to start an agent on a remote host.
- Add `pinrail session wait --news`, with which an agent waits for news of
  several agents at once: a stage that ended, a note, a question for you, a turn
  that ended or an exit. `--mine` covers every agent it started. Update the
  skill in Settings › Agents.
- Show the number of sessions and open work items beside each repository in
  **Settings › Projects**. Click a number to open the list.
- Print whether the agent received a message, or why it waits, in `pinrail
  send`. `pinrail message show` prints it again later, `pinrail message
  withdraw` withdraws a message that still waits, and `pinrail session show`
  lists those the agent has not received.
- Offer to move the work items and reviews of a repository that has another name
  now, for example because its checkout got a remote. Click **Move…** on the
  card in the sidebar.
- Choose the host in the browser extension's **New session** page, to start an
  agent on a remote host.
- Group the sessions that a session started by state in its header's list, with
  what each agent is doing. The list also shows the sessions that those started.
- Click a message or a task that an agent sent to another session, in its
  thread, to read all of it. A message sent to several sessions shows once.
- Add `pinrail archive` and `pinrail unarchive`. An agent can archive the
  sessions it started, and bring them back. Update the skill in Settings ›
  Agents.
- Add `pinrail list --mine`, which lists only the reviews and questions of the
  agents that an agent started. The skill tells agents to leave those of your
  other sessions alone. Update the skill in Settings › Agents.
- Merge a repository into another one, with **Merge into repository…** in its
  menu in **Settings › Projects**.

### Changed

- Show the messages waiting on the agent as Markdown, in a session's details and
  above the message box. Click Show more, or the message above the box, to read
  a long one.
- Show your messages and prompts, and those agents send each other, as Markdown
  in a session's thread.
- Show the reviews and sessions that an agent names in a reply, a note, a comment
  or a work item by their names, where their ids showed.
- Tell an agent which session a message or a task comes from when another agent
  sent it, and that it is not your approval. `pinrail session show` names the
  sender too.
- Show messages as Markdown in the browser extension's side panel, and reviews and
  sessions by their names. Click a waiting message to read it whole.
- Tell agents in the Pinrail skill to write their messages to other agents in
  Markdown. Update the skill in Settings › Agents.
- Show the handle, state, stage and last status of each session in
  `pinrail runs --mine`, with only its latest run. An agent that was resumed is
  no longer missing from `--mine --live`.
- Let agents that the same session started write to each other by their
  handles, and to that session as `parent`, in `pinrail send` and
  `pinrail session`. `pinrail start --handle <name> --private` keeps a handle
  from the others. Update the skill in Settings › Agents.
- Send one message to a session and the agents running under it: click the button
  with their number in the message box. An agent reads in its next
  `pinrail status` what you wrote to the agents it started.
- Add `--to <sessions>` and `--mine` to `pinrail send`, which send one message to
  several sessions. Update the skill in Settings › Agents.

### Fixed

- Fix a work item's pill turning white under the pointer in light themes, such
  as Solarized Light.
- Fix the diffs of the change-map and code review plugins when git is set to
  use an external diff tool, such as difftastic, or to always color its
  output.
- Fix an error when J or K is held with an item open in the side panel. A
  held key now opens up to eight items a second.
- List and connect an agent that is installed on a remote host but has never
  run there. Its page said that no agents were found.
- Show in `pinrail session show`, `session wait` and `sessions` that an agent
  has exited, with its exit code or signal and the command that resumes it. The
  session showed as finished. `session wait --until stopped` now also returns
  when the agent exits after a finished turn.
- Show the signal that ended an agent, such as KILL, in its session.
- Fix a `pinrail` command of an agent on a remote host that could wait up to 10
  minutes when it ran just as Pinrail connected to the host.
- Fix **Log in** on a host when the login ends at once: the host stayed logged
  out, and the next **Log in** opened a terminal that had already exited.
- Keep the old keys of work items as links in messages, notes and comments after
  the items move to another repository or its key prefix changes.
- Move the sessions of a checkout when it gets a remote or its remote changes.
  Idle and stopped sessions stayed under the old name.
- List the worktrees of a repository without a remote under the name of its main
  checkout. Each was listed under its own folder's name.
- Show the recent folders on the browser extension's **New session** page. The
  list was empty, and **Start** stayed disabled until you typed a path.
- Fix a message lost when a long Claude Code session is resumed. It was typed
  into the menu that asks how to resume, and showed as received. It now waits
  until you answer the menu.

### Security

- Update the `zbus` crate for RUSTSEC-2026-0724. On Linux, a message from
  another program could stop the app's D-Bus connection, which it uses for
  notifications.

## [0.9.0] - 2026-12-27

### Highlights

- **Run agents on other machines.** Add a Linux, macOS or Windows machine as a
  remote host, over SSH or by pairing it with a code. Its agents keep running
  when you close your laptop.
  [Remote hosts](https://pinrail.dev/docs/using/remote-hosts/)
- **Your own terminals.** Open terminals in a panel at the bottom of the
  window with ⌘J, or Ctrl+J on Linux and Windows, on this computer or on a
  remote host. [Terminals](https://pinrail.dev/docs/using/terminals/)
- **Workspaces.** Keep work and personal projects apart, and switch between
  them from the sidebar.
  [Workspaces](https://pinrail.dev/docs/using/workspaces/)
- **Agent usage.** See how much is left of your Claude Code, Codex,
  Antigravity CLI and Grok CLI limits, and when each one resets.
  [Subscription limits](https://pinrail.dev/docs/agents/supported/#subscription-limits)

### Added

- Add remote hosts in the new Hosts page of Settings, from your SSH config or
  by an SSH destination. Pinrail installs, upgrades and uninstalls itself
  there. A host that needs a password or a two-factor code opens a terminal in
  which you log in once.
- Add a remote host without SSH by pairing it with a code, with two commands
  that you run on the host.
- Connect to a remote host directly over Tailscale, the local network or a
  VPN. Pinrail uses SSH when the address cannot be reached, and switches back
  once it can.
- Run agents and terminals on remote Windows hosts, on x86-64 and ARM64.
- Choose the host of a new session in **New session**, with the host's recent
  folders and completion of typed paths. Files that you attach to a message
  are uploaded to the host.
- Add `--host` to `pinrail start`, which starts an agent on a remote host.
- Show what runs on each host in Settings › Hosts: its sessions, terminals,
  agents, connection and paired devices. You can stop sessions, close
  terminals and unpair devices there.
- Show in Settings › Hosts which computer is using a remote host, and since
  when. **Take over** asks first and says how many agents run there, and the
  computer that lost the host can take it back.
- Connect the agents found on a remote host when you add it, and update them
  with **Update all** in Settings › Agents.
- Show the host of a session in the sidebar, and as a badge beside the
  session's title. While the host is not connected, the badge says why.
- Choose an icon for each host, such as a cloud or a GPU.
- Keep agents running on a Linux host after you log out, by turning on
  lingering. When the host refuses, its page shows the command to run.
- Deliver the statuses of the agents on a host in order once a dropped
  connection is back.
- Keep open terminals running when the connection to their host drops for a
  moment or switches to a faster route.
- Show the host of each run in `pinrail runs`, and as `host_name` in
  `pinrail runs --json`.
- Add a panel for your own terminals. ⌘T opens one in the folder of the
  session or review you look at, and the menu beside **+** opens one in
  another folder or on a remote host. The terminals keep running while the
  panel is hidden and when Pinrail updates.
- Add **Open terminal here** to a session's menu.
- Add workspaces, which group projects and repositories. The switcher in the
  sidebar, ⌃1 to ⌃9 and the command palette select one, and every page then
  shows its work alone. A workspace can stay quiet while another is selected.
- Show how much is left of your agents' subscription limits, from a button
  beside Settings in the sidebar. The button turns amber when 20% or less of a
  limit is left, and red when nothing is left.
- Search across Settings with `/` or the search field in the sidebar.
- Add `pinrail resume`, which resumes a stopped session from the command line.
  The session keeps its handle.
- Add `pinrail browser a11y`, which checks the accessibility of a shared tab
  or of one element with axe-core, and says how to fix each problem.
- Add an install script for Windows. Run
  `irm https://pinrail.dev/install.ps1 | iex` in PowerShell to install the app
  and the `pinrail` command.

### Changed

- Archive the sessions that a session started when you archive it, and stop
  their agents.
- Move the running agents to Settings › Hosts, and remove the Running agents
  page.
- Move the Projects page into Settings. Open it with ⌘4, or with **Manage
  projects…** at the end of the Project or repository filter.
- Show Settings as a page that fills the window. Press Esc or **Back to the
  app** to return.
- Group the Settings sidebar into Preferences, Workspace, Agents & tools and
  System, and separate closing and quitting from startup in General.
- Rename **Remove** to **Disconnect** on a connected agent, and **Update
  agents automatically** to **Connect agents automatically**, which also
  connects the agents on a remote host you add.
- Include your terminals when you quit Pinrail. The setting is now **Quitting
  with agents or terminals running**.
- Show connected browsers in order of recent activity in Settings. Expand a
  browser to see its permissions or remove it.
- Scroll only the sessions in the sidebar. The workspace switcher, the pages
  and the settings button stay in view.
- Show **Send feedback** as an icon beside the settings button.

### Fixed

- Draw a session only once it has loaded. A long session showed only its
  messages to other sessions and its runs for a moment.
- Leave everything Pinrail draws on a page out of the screenshots that
  agents take. The outline of **Follow agent**, pick markers and the
  recording bar could show in them.
- Keep the first letters you type right after Ctrl+K or Ctrl+P on Windows.
  On a busy computer the search could open without them.
- Keep the last click and its screenshot when you stop a Record button
  recording right after it. The browser extension could lose them, and a
  recording with no other step was dropped.
- Reconnect to a remote host as soon as the network changes, such as when
  you turn on Tailscale. It could take up to a minute.
- Send queued messages to an agent as soon as its host reconnects.
- Draw scrollbars as thin bars in the theme's colours, in the app and in
  plugin views. The system's grey track no longer shows when the pointer
  is over a scrollbar.
- Make your SSH agent available to the agents that Pinrail starts on this
  computer, for commands such as `git push`, and to the terminal in which
  you log in to a remote host.
- Draw a single line at the edge of the sidebar. A second line showed
  beside it on every page.
- Fix an Esc key press that could be lost while a review was opening in
  the side panel.
- Fix a plugin that could be missing from the list right after it was
  installed.
- Align the text of a long answer choice to the left when it wraps onto
  a second line.
- Fit a session's terminal to its view when you open it. It could keep an
  earlier size until you clicked it.
- Keep a session under its repository when its agent runs a `pinrail`
  command from a clone inside the checkout, such as one in a `vendor`
  folder.
- Open a review as a page from a session that is still loading. The click
  could be lost.
- Keep a session running until its last agent ends, when it is open both
  in Pinrail and in your own terminal.
- Keep options menus inside the window. The last items of a menu opened
  near the bottom, such as the sidebar's sessions menu, could not be clicked.
- Sort the work items in a session's details by latest activity within each
  status.
- Remove npm's warning about install scripts from the plugins that
  `pinrail plugins new` creates with the `typescript` and `react` templates.

### Security

- Stop the browser extension's screenshots from showing a tab or a site you
  did not share. An agent, a recording or a pick could get such a picture
  if you switched tabs, or the tab went to another site, just as the
  screenshot was taken.
- Block WebRTC in plugin views in the app. A plugin could use it to send
  data over the network. On macOS, also block `preconnect` links, which
  could open a connection. The block is tested on macOS only.
- Update es-toolkit in the markdown plugin to 1.54.0 for
  GHSA-mc5p-3gj7-h877.

## [0.8.1] - 2026-12-17

### Changed

- Ask for the browser extension's access to all sites when it is
  installed. The side panel can then share any site from the new session
  page, and attach a screenshot to picks, with no prompt for each site.
- Update libghostty-vt, the terminal emulator in sessions, to 1.1.0.
  It fixes crashes on resizing or scrolling a terminal that shows many
  emoji or links, keeps emoji of several characters in a restored
  terminal, keeps a line's indentation when you copy it with a triple
  click, and stops `clear` on macOS from pushing the screen into the
  scrollback.

### Fixed

- Show the work item list grouped as you set it when the window opens
  on it, without a regroup a moment later.
- Include the errors a page logs while it loads in the answer of
  `pinrail browser reload --wait` on a busy computer.
- Stop a click on a toolbar button from showing its tooltip over the
  menu it opens, on Linux.
- Keep a long thread where you scrolled to as older entries are drawn
  above, without a jump back to its end.
- Draw scrollbars in the theme's colours when macOS shows them always,
  in place of a light grey track that clashed with themes such as
  Solarized Light. Plugin views do the same with the SDK the app serves.
- Include a click's screenshot in `pinrail browser replay` when the
  agent asks for the replay right after the click.
- Keep the first steps of a Record button recording, which the browser
  extension could drop when a person acted as soon as **Stop** appeared.
- Draw the cursor on the right row when a terminal is first shown after
  a program moved it outside its scroll region.

## [0.8.0] - 2026-12-16

### Highlights

- **The browser extension.** See your sessions in the side panel of Chrome or
  another Chromium browser, beside the page you are building.
  [Get the extension](https://pinrail.dev/browser/) or
  [read how to set it up](https://pinrail.dev/docs/browser/)
- **Point at what you mean.** Pick elements on a page and send them to an
  agent with your message.
  [Picking elements](https://pinrail.dev/docs/browser/picking/)
- **Share a tab with an agent.** The agent reads the tab's console, network
  requests and elements, and acts in the page if you allow it.
  [Inspecting a tab](https://pinrail.dev/docs/browser/inspecting/)
- **Name another session in a message.** Type `@`, and your agent can read
  that session and send it a message.
  [Writing to the agent](https://pinrail.dev/docs/using/sessions/#writing-to-the-agent)

### Added

- Add an extension for Chrome and other Chromium browsers. Its side panel
  shows your sessions, where you message agents, use their terminals, answer
  their questions, start and resume agents, and add work items. The number on
  its icon counts the sessions that need you.
- Pick elements on a page, or drag over a region, and send them to an agent.
  The agent gets each element's selector, your comment, its component and
  source file in a development build, and a numbered screenshot.
- Compare each picked element as sent and as it is now with **Check again** in
  the **Picks** tab.
- Share a browser tab with one or more sessions. Their agents read its console
  messages, network requests, elements, styles and screenshots with
  `pinrail browser`. The session's header lists the shared tabs, and its menu
  stops sharing each one.
- Choose how a tab is shared: read only, with actions, or for full debugging.
  The panel warns when actions are allowed on a site that looks like
  production.
- Choose how a session started from the side panel shares the tab beside it.
- Connect a browser by comparing a code in the app and choosing what the
  browser may do. **Settings › Browser** lists the connected browsers.
- Let an agent slow a shared tab's network or CPU with
  `pinrail browser throttle`, when actions are allowed. The side panel shows
  what is slowed, with **Stop**.
- Name another session in a message by typing `@`. The agent can read that
  session with `pinrail session show` and send it a message with
  `pinrail send`.
- Pin a session with **Pin** in its menu to keep it in a **Pinned** group at
  the top of the sidebar and of the browser extension's list.
- Let agents report a problem with Pinrail, or an idea for it, with
  `pinrail feedback`. The report waits in your inbox, where you can edit it
  and send it. Settings › Privacy can send reports without asking, or turn
  them off.
- Add `--handle` to `pinrail start`, which gives the session a name to use in
  `pinrail send`, `session`, `output` and `stop`.
- Add a Running agents page to Settings that lists every running agent, and
  stops one or all of them.
- Install Pinrail on macOS or Linux with
  `curl -fsSL https://pinrail.dev/install.sh | sh`, which checks each download
  against the release's checksums.
- Correct a comment on a work item with `pinrail items comment --edit`.
- Show where a link in a session's terminal leads when you point at it.
- Link work item keys and review ids that an agent writes as inline code.
- Open the files that Antigravity CLI and Codex link in their replies.
- Recommend the code-review and markdown plugins in the setup, with list and
  feedback.

### Changed

- Open the inbox's list of sessions faster.

### Fixed

- Show the elements picked in the browser as pills in the Waiting on the
  agent list of a session's details.
- Fix copying from programs in a session's terminal, such as tmux copy
  mode or vim over ssh, which left the clipboard unchanged in the app.
- Fix screenshots from `pinrail browser screenshot` that showed
  empty boxes for images still loading, the page's sticky header across
  an element, or repeated strips of an element or page taller than the
  screen.
- Show messages that you queue in Claude Code's terminal while it works
  in the session's thread. Each one is marked as queued until Claude Code
  takes it. An edited message shows again with its new text.
- Show messages that you send to Pi while it works in the session's
  thread, marked as queued until Pi takes them.
- Show messages that you send to OpenCode while it works in the
  session's thread, marked as queued until OpenCode takes them.
- Fix tables in a session's thread that were cut off at the right when
  their cells held long paths or URLs. Such cells now wrap after a slash.
- Show the Terminal view of a session opened in the inbox's side panel,
  with **Open the terminal** when its agent waits for an answer there.
- Fix a sent message that names a work item scrolling the session's thread
  sideways when the thread is narrow.
- Fix long messages that stayed in an agent's input until you pressed
  Enter again.
- Fix messages typed into an agent that has not turned on bracketed
  paste, such as one still starting, which arrived with stray
  characters.
- Fix messages that were not submitted in an agent that asks for every
  key as an escape code through the kitty keyboard protocol.
- Press Enter again in an agent's terminal when a message you sent is
  still not submitted a few seconds later and the agent is idle.
- Fix messages that GitHub Copilot did not submit while no window
  showed its terminal.
- Fix a session's thread that showed only the last of several replies
  that Antigravity CLI gave in one turn.
- Fix a permission banner and an inbox notice that Antigravity CLI
  caused when a plan was left to review but needed no answer.
- Fix a prompt that the thread showed again each time Antigravity CLI
  started a turn on its own after a background task.
- Fix a reminder that Claude Code scheduled for itself, which the thread
  showed as a message from you.
- Remove everything Pinrail added to an agent's settings when you remove
  the agent: Codex's trust in Pinrail's hooks, OpenCode's empty plugin
  list, and the empty hooks files of Grok and GitHub Copilot.
- Fix a second window or the browser extension losing a terminal's
  scrollback when the main window resized it.
- Fix `pinrail-host status`, which disconnected the app and made every
  open terminal connect again.
- Fix terminals that showed a blank or old screen after the connection
  dropped, stayed blurry after a move to another display, kept the old
  size after a resize made while connecting, or shrank to one column
  while hidden.
- Tell a program in a terminal when it loses focus, such as when you
  click outside the terminal or switch to another window.
- Keep a file that was still uploading when you left a session attached
  to your message.
- Keep a session unread when you mark it unread from the sidebar while it
  is open.
- Reload an open thread when the app may have missed changes.
- Focus the reply box when you switch from the terminal back to the
  summary.
- Show the errors of every agent after **Update all**, not only the last
  one.
- Show images in notes whose link starts with `Attachment:` in capitals.
- Fix the markdown plugin, which showed a review's context with comment
  buttons, or showed the previous review's context.

## [0.7.0] - 2026-12-08

### Highlights

- **Run your agents in Pinrail.** Start and resume eight agents, and follow
  each one in a summary, in its terminal or in both. They keep running after
  you quit the app.
  [Read the post](https://pinrail.dev/blog/run-your-agents-in-pinrail/)
- **See which session needs you.** Each session shows whether its agent needs
  you, is working, has finished, is idle or has stopped.
  [What the agent is doing](https://pinrail.dev/docs/using/sessions/#what-the-agent-is-doing)
- **Write to your agents.** Pinrail types your message into the agent's
  terminal, with the screenshots and files you attach.
  [Writing to the agent](https://pinrail.dev/docs/using/sessions/#writing-to-the-agent)
- **One inbox for everything.** Reviews, questions, work items and sessions
  are in one list, with what waits on you first.
  [The inbox](https://pinrail.dev/docs/using/inbox/)
- **Agents that start other agents.** An agent can give tasks to other agents,
  wait for them and read what they did.
  [Delegating to other agents](https://pinrail.dev/docs/using/delegation/)
- **Pinrail for Windows.** The app runs on Windows, on x64 and ARM64.
  [Install Pinrail](https://pinrail.dev/docs/getting-started/install/)

### Added

- Add a Windows app, for x64 and ARM64, which installs without administrator
  rights.
- Start and resume agents in Pinrail: Claude Code, Codex, OpenCode, Copilot
  CLI, Cursor's CLI, Grok CLI, Pi and Antigravity CLI. A terminal host keeps
  them running after the app quits.
- Report what each agent is doing. **Connect** in Settings › Agents installs
  the Pinrail skill together with the agent's hooks, extension or plugin, and
  leaves your own settings as they are.
- Show each session as **Summary**, **Terminal** or **Split view**. Ctrl+` or
  ⌘⇧T (Ctrl+Shift+T on Linux) switches between the summary and the terminal,
  and each session remembers its view.
- Show whether each session needs you, is working, has finished, is idle or
  has stopped, in the sidebar, on the Sessions page and beside the session's
  title.
- Sort the sidebar by **Priority**, which lists the sessions that need you
  first, and filter the Sessions page with **Needs you only**.
- Resume a stopped session with **Resume** in its header, including one that
  you started in your own terminal. Choose another folder if its own was moved
  or deleted.
- Open a Claude Code session that still runs in your own terminal with **Open
  in Pinrail**.
- Resume the agents that a restart of the computer stopped, with **Resume
  all** on the Sessions page.
- Write to an agent from its session. Pinrail types the message into the
  agent's terminal once the agent is idle. An agent in your own terminal
  receives it with its next status.
- Attach files and screenshots to a message, or to the first message of a new
  session, by pasting, dropping or picking them.
- Type `@` in a message to name a review and `#` to name a work item. Both
  show as pills with their title and status.
- Press Up in the message box to recall what you sent the session earlier.
- Show in the summary a question or a permission that the agent waits for in
  its terminal, with **Open the terminal** to answer it.
- Paste screenshots and copied files into a terminal with ⌘V, and drop files
  on it to paste their paths.
- Find text in a session's terminal with ⌘F, and open a link with a ⌘-click.
  On Linux and Windows, use Ctrl+Shift+F and a Ctrl-click.
- Show Nerd Font icons in the terminal without a patched font.
- Add a **Terminal** section to Settings, with the renderer, Option as Meta,
  the screen reader, clipboard writes and the view a session opens in.
- Set arguments for every start and resume of an agent, such as
  `--model opus`, in Settings › Agents.
- Start an agent on a work item from the item's panel, or with **Add and
  start** in the quick add. The session gets the item's title and description
  as its task, and claims the item.
- Send an agent that Pinrail starts a short note on how to use work items,
  before your first message.
- Let OpenCode read the files attached to a session, and let Codex run the
  `pinrail` command outside its sandbox. Update both in Settings › Agents.
- Ask what to do with the running agents when you quit Pinrail. **Quitting
  with agents running** in Settings › General sets the answer once for all.
- Add a welcome screen that connects the agents found on your computer,
  installs the plugins you pick, adds the `pinrail` command to your PATH and
  starts your first session.
- Combine reviews, questions, work items and sessions in one inbox, with the
  tabs **All**, **Waiting on you**, **Unread** and **History**, and filters by
  kind, project, repository and plugin.
- Say on each row of the inbox what changed since you last looked. Mark a row
  read with U or done with E, and every row read with Shift+U.
- Open a work item or a session from the inbox in the side panel beside the
  list.
- Mute a work item's or a session's notifications with the bell in its header.
- Add a Notifications section to Settings, with switches for each kind of
  notification, quiet hours, and the muted projects and repositories.
- Mark read updates in the inbox as done on a schedule, with **Mark read
  updates as done** in Settings › General.
- Show the number of unread updates beside **Inbox** in the sidebar.
- Press ⌘P to go to a session. The sessions that need you are first.
- Give every session a name, an adjective and a chemical element such as
  **Careful Calcium**. Click the name in the session's header to change it.
  **Element tiles** in Settings › Appearance and **Show the periodic table**
  in the command palette show the elements.
- Add a menu to each session in the sidebar to archive, delete, stop or resume
  it, mark it read or unread, and copy its id.
- Show an image in a note, a question or a message as a thumbnail that opens
  in a pop-up.
- Choose how tables look in messages, notes and work items, in Settings ›
  Appearance.
- Add `pinrail start`, `runs`, `stop`, `attach` and `output`, which start an
  agent, list the running ones, stop one, and show its terminal or its last
  lines. They need the setting `runtime.cli_control`.
- Add `pinrail send`, `pinrail session show`, `outline` and `wait`, which send
  a session a message, read what it did, and wait until it has finished or
  needs you.
- Add `pinrail sessions` and `pinrail agents`, which list the sessions and the
  agents that Pinrail knows about.
- List the sessions an agent started under its own session in the sidebar, and
  link them in both threads. Turn off **Nest started sessions** to list them
  as rows of their own.
- Teach agents to start other agents in the Pinrail skill, and print the guide
  with `pinrail docs delegating`.
- Search the full text of work items on the Work items page, best match first,
  by number or key too.
- Add `pinrail items search`, which searches open and closed items and their
  comments. `pinrail items add` lists the items most like the new one.
- Add `pinrail items claim` and `pinrail items cancel`, and show several items
  at once with `pinrail items show --brief`.
- Show every level of sub-items with `pinrail items list --tree`.
- Count sub-items at every level, mark each repository's next item, and fold
  every parent at once on the Work items page. A done or cancelled item starts
  folded.
- Open the parent of a work item with the button beside **Parent**.
- Print only a review's decision with `pinrail show <id> --decision`.
- Write a log to `core.log` in Pinrail's data folder. Set `PINRAIL_LOG=debug`
  to log every request.
- Filter the change-map plugin's files with `/`, and go to the next or
  previous file with Shift+N and Shift+P.

### Changed

- Move **New session** under **Inbox** in the sidebar, and **Work items**
  above **Sessions**. ⌘2 now opens Work items and ⌘3 opens Sessions.
- Stop a session's agent when you archive the session, if Pinrail runs it.
- Require Codex and Antigravity CLI to be connected before Pinrail starts
  them. **New session** connects them with one click.
- Refuse a claim by an agent on a work item while an item it depends on is
  open. You can still claim it in the app.
- Refuse a plugin with a file name that Windows cannot hold, such as
  `view/aux.js`, on every system. An installed plugin keeps working.
- Follow the inbox's settings in system notifications. A kind, project,
  repository, work item or session that you muted is never announced.
- Start the session with Enter in the first message of the New session page.
  Shift+Enter starts a new line.
- Leave a free-text answer with Enter in the feedback plugin. Shift+Enter
  starts a new line.
- Keep messages that the agent has not received at the top of the message box,
  where you can delete them. A message joins the thread when the agent
  receives it.
- Hold a message until the agent has started. After a minute, the waiting
  message shows **Type now**.
- Follow the terminal to the new session when an agent goes on in one, as
  after `/clear`.
- Read the status of a session that Pinrail runs from its terminal, when the
  agent reports there and is not connected.
- Stop showing a state for a session whose agent reports none.
- Open a session's page at once when you start any agent. The session's
  details show the agent's own id as **Agent session**.
- Select the agent you use most when you start one. Pinrail counts the
  sessions of the last 30 days.
- Show the same two rows in every session's header, with Archive, Mark as
  unread and Copy session id in its **⋯** menu.
- Show what a working agent is doing above the message box, in the theme's
  `working` colour.
- Show the lines of a session's thread in one compact style, with an icon and
  the time on each.
- Show an ended run as one message in the Terminal view, with **Resume** above
  its last screen.
- Show the state of a session's terminal with a coloured dot in the bar below
  it.
- Mark questions that were withdrawn, declined or expired with a badge, and
  show the reason.
- Darken an agent's text that nearly vanishes on a light theme's background.
- Fit a session's header, details and the quick add to narrow windows.
- Make the divider of the split view easier to find.
- Show a sidebar session's full title, state, agent and branch in its tooltip.
- Open a session you return to where you left it, or at its newest message if
  you were there.
- Keep a page's open side panel and scroll position when you come back to it,
  and the folded parents on the Work items page across restarts.
- Open a review from a work item's side panel in that panel.
- Start the quick add on the repository of the open work item.
- Offer done and cancelled items in the `#` list, and search the `#` and `@`
  lists by several words.
- List a parent first when any item under it is in progress, when work items
  are ordered by status.
- Move the arrow that shows a work item's sub-items beside its status icon.
- Give a new project the colour that the fewest projects have.
- Fold a long context above the document in the markdown plugin.
- Tell agents in the Pinrail skill to fence a diff that has a line of three
  backticks with four. Update the skill in Settings › Agents.

### Fixed

- Hide the worktrees that Claude Code and Codex create on their own from
  the New session page's folder list.
- Fix **Choose a folder…** in the New session page's folder list, which
  did not open the folder dialog.
- Remove the empty space under the summary in the split view.
- Keep the message, agent and folder on the New session page when you
  leave it and come back, until the session starts.
- Stop a long session's thread from jumping back to its end when you
  start scrolling up while older entries are still being drawn.
- Update the `.deb` and `.rpm` packages from Pinrail itself: _Restart_
  installs the new version after your system asks for your password,
  instead of sending you to the releases page.
- On Windows, leave out a plugin's skill when one of its files is named
  outside the skill's folder, with a backslash or a drive.
- Keep the parents of matching items in
  `pinrail items list --tree --search`.
- Show an SVG file attached to a message as a file in the thread,
  instead of a broken thumbnail.
- Install the Pinrail skill in the folder an agent's configuration
  variable points to, such as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, where
  its hooks already go.
- Let you delete a message that the agent did not confirm, and send it to
  the agent's next status with Retry once the agent has exited.
- Show each symbol in a terminal, such as ⚠, in its own colour, instead
  of the colour it was first drawn in.
- Make `pinrail output --wait-for` succeed when the run shows the text
  just before it ends.
- Send a message's Delete, Type now or Retry, and a session's Delete or
  Stop, once when the button is clicked twice, instead of showing an
  error.
- Highlight the update open in the side panel in the inbox, as an open
  review already is.
- End a drag of the divider between a session's summary and its terminal
  when the system cancels it, instead of leaving the window resizing.
- Keep a long session's thread steady as you scroll up and older entries
  appear above.
- Scroll to an earlier stage of a long session when you click it in the
  session's details, also when the thread is at its end.
- Show a long message sent to Claude Code once in the session's thread,
  without Claude Code's `<pasted_content>` tags.
- Keep an agent running when Pinrail reconnects to its terminal host just
  as the agent starts.
- Keep a submenu open while the pointer moves slowly toward it across
  another row.
- Copy a line of a session's thread without the time beside it.
- Show a terminal as ended on Linux when its program exits as soon as it
  starts.
- Open a work item's files, and the files of its comments, with their
  default program when you click them.
- Show Claude Code's reply and the next prompt in a session's summary when
  its hook report is lost, such as when Claude Code cancels a slow hook.
- Apply Pinrail Host's Developer Tools and privacy permissions on macOS to
  the programs that agents run in Pinrail. Each program counted as an app
  of its own, so newly built programs waited for the macOS first-launch
  check and privacy prompts did not name Pinrail Host.
- Move to the last page of the inbox when the current page empties, for
  example after its updates are marked done. The inbox said that all was
  caught up, and the updates on the earlier pages could not be reached.
- Empty the search field when Clear filters is pressed on the Work items
  and Sessions pages. The field kept the old search text while the list
  showed every item.
- Show the error of a failed Claude Code turn, such as a lost connection,
  on the line that says the turn failed. The thread showed only the
  error's type, such as `server_error`, as Claude Code's reply.
- Show a work item's key on one line in a Markdown table's narrow column.
- Start new agents under the current build's terminal host after an
  update. They were started by a process of the build before the update,
  so macOS did not apply the grants of Pinrail Host to them.
- Keep the window up to date after Pinrail's server restarts. Its updates
  could stop without an error, so new reviews and questions did not show
  until the window was reloaded.
- Offer to open a Codex session in Pinrail when neither its hooks nor a
  run of Pinrail's tell whether it still runs, after a warning, as Claude
  Code's sessions are.
- Keep the Work items list in place when a parent folds or unfolds
  beside an open item. It jumped back to the top.
- Open the inbox filtered to a project or repository from the sidebar,
  the Projects page and the command palette. These links opened the whole
  inbox.
- Fix ⌘D, which declines questions or discards a review, with a review
  open beside a session's thread. From the thread it now declines the
  thread's questions, and from the review's panel it discards the review.
- Count everything that waits on you in the inbox's **Waiting on you**
  heading, with a link to the tab when the list shows only the first 200.
- Count in the inbox's tabs what the filters and the search keep, and show
  in its title how much of the whole that is, such as "1 of 2".
- Keep a notification's title readable in a narrow inbox beside an open
  review.
- Stop notifying about sessions the sidebar leaves out, those known only
  from an agent's hooks and archived ones. An agent that waits for you
  still notifies you, and its session shows in the sidebar again.
- Show in a session's summary when an agent running in its own terminal
  waits for a permission, an answer or a sign-in, and where to answer it.
- Offer only a repository's checkouts as its folders when starting an
  agent. A folder that a `pinrail` command ran from outside a checkout no
  longer becomes the repository's default folder.
- `pinrail items add --file` refuses a breakdown when one of its items has
  a field it does not know, such as `description` instead of `body`. The
  error names each field and the item's ref, and no item is added.
- An agent started on a work item now gets the item's comments in its
  first prompt. Each attached file is named in the prompt, with the
  `pinrail items show` command that saves it.
- The inbox's side panel keeps the same width whether it shows a work
  item, a session or a review.
- The inbox's title, search box, **Mark all as read** and **Filter** stay
  on one line in a narrow inbox, where **Mark all as read** shows only its
  icon. The inbox's tabs no longer wrap.
- The side panel covers the list when the two do not fit side by side,
  also when a page opens with the panel already open.
- A session's thread keeps an agent's earlier reply when the agent
  replies again in the same turn, as it does when a background job ends.
- ⌘Enter in the quick add dialog on the new session page adds the work
  item without starting the session.
- ⌘⇧C opens the quick add while a review has the focus. The Navigate
  menu also has **Add Work Item…**.
- A table in a message or note no longer splits short words, such as an
  id or a time, across lines to make room for a long column.
- A message typed into a session that Pinrail runs no longer shows as not
  confirmed when its agent's hooks are off. The agent starting work
  confirms it, and the next waiting message is typed when the turn ends.
- A session started from Pinrail is listed under its repository and branch
  from the start, also when its agent does not report status.
- Messages you write to a session while it is not running are typed into
  its terminal once you resume it in Pinrail.
- With a session open, the sidebar marks only the session's own row, not
  Sessions as well.
- A filter's search field keeps the focus when you open its menu by
  pointing at it and then click it.
- A message typed in a session's message box stays there when you open
  another page or session and come back.
- A session's terminal no longer touches the left edge of its view.
- A diff in a question's context no longer starts with an empty file
  when it opens with a blank line.
- `pinrail status` says the status was sent when no stage is open, so
  agents no longer send a note twice. Update the Pinrail skill in
  Settings › Agents for the matching advice.
- **Closed sub-items** on the Work items page also shows the closed items
  under a closed sub-item, so a done sub-item with its own sub-items can
  be unfolded.
- Crash reports from the window keep each stack frame's function, file
  name, line and column. The address before the file name is still
  removed.
- In a narrow window, a work item's repository no longer runs under its
  badges. The repository is shortened first, and an item blocked by
  several others shows the first and how many more.
- An agent's reply in a session thread no longer shows **Show more** and
  a faded last line when it fits, after the window was made wider.
- Opening or closing the side panel on the Work items, Sessions or inbox
  page no longer scrolls the item you clicked out of view.
- `pinrail status` and the other session commands now find the session of
  Cursor Agent.
- A long session's thread now opens at its newest message. It used to
  stop short of the end, or scroll back up once the older messages
  loaded.
- The breadcrumb on a session's page now names that session after a quick
  switch between sessions, not the one shown before.
- A question opened from the inbox or a link now shows at once in the
  side panel and in its session's thread, and stays in view. It used to
  show alone first, and in a long session it ended up out of view.
- Opening a work item or a review from a session's details keeps the
  thread where you were reading. The narrower thread used to move what
  was in view.
- An agent's reply now shows in a session's thread where it was written,
  after what the agent did during its turn, and a message you typed into
  the agent's terminal is no longer followed by an empty gap.
- The search fields of the inbox and of the Sessions, Work items and
  Projects pages keep text entered while the page updates. The text was
  sometimes dropped.
- A plugin view that hands over a decision is told only that it was
  submitted. It was sometimes sent the review again as read-only first.
- Esc and the arrow keys now always work in the What's new dialog. A key
  pressed while the app was updating was sometimes ignored.
- A key pressed while the app is updating is no longer ignored in a
  review, a menu, a session's questions or the shortcut field in Settings.
  Esc sometimes left the review panel or a menu open.
- A code review's decision that an agent reads shows a proposal without a
  file, such as a reply to a thread, without the location `None:None`.
- `pinrail plugins skill` says when a plugin has no skill, and points to
  `pinrail plugins describe`. It used to say that the skill was not found.
- A text refused for its length is no longer repeated in the refusal, which
  gives its length and the limit instead. A question whose context is too
  long suggests adding the rest as a file with `--attach`.
- `pinrail withdraw` prints how a review ended when the person decided it
  in the meantime, and exits with 0. It used to be refused because the
  review was no longer pending.
- A payload refused for a property that its plugin does not take names the
  properties the plugin takes there, and the closest one when the name looks
  like a typo.
- `pinrail` points to the right option when an agent passes one that agents
  often guess wrong, such as `--note` for `--comment` on a work item or
  `--context-file` for `--context @FILE`. A context that starts with `-`
  gets a tip on how to pass it.
- In a code review, **n** and **p** go to the proposals in the order the
  page shows them. A proposal on a line outside the diff, which is shown
  after its file's diff, is no longer visited before the others. When
  the focused proposal is off screen, as the first one can be when a
  review opens, **n** and **p** scroll to it first. A jump to a proposal
  far down a long review no longer stops short of it.
- A code review with no comments at all, neither proposed nor your own,
  is handed over with **Approve**, and the decision that an agent reads
  starts with **Approved**, as a change map's does. It used to show only
  the review's head.
- Connecting Antigravity CLI installs the Pinrail skill in
  `~/.gemini/antigravity-cli/skills`, the folder Antigravity reads, and
  removes the copy from `~/.gemini/config/skills`.
- Moving the last open sub-item of a work item to another parent closes
  the old parent, as closing that sub-item does.
- A menu taller than the room around its button opens on the side with
  more room and scrolls. It used to run off the window.
- A diff in a session's thread no longer flickers when the session opens.
- The **Waiting for you** badge on a review in a session's thread stays on
  one line.
- A work item's side panel names each of its sessions as the session's
  header does. A session whose last status had no text showed no name.
- In the change-map plugin, the side panel's width is capped at 2,000
  pixels, so a wider panel no longer fails to save its width. Dragging the
  edge of the side panel or the top of the diff drawer is smoother with a
  large diff open, and a drag that the system cancels now ends where it
  was.

### Security

- Update the `cookie`, `url` and `zip` crates for RUSTSEC-2026-0594,
  RUSTSEC-2026-0592 and RUSTSEC-2026-0548.
- Update the `serde_json` crate for RUSTSEC-2026-0649 and
  RUSTSEC-2026-0650.
- Update DOMPurify in the markdown plugin to 3.5.1 for GHSA-qm7q-q8h9-jg8q
  and GHSA-hrxw-jjj6-2g2j.
- Update react-router to 7.18.7 for GHSA-2rq8-3rm6-2w8f,
  GHSA-qhgm-jj2j-75wj and GHSA-mjj8-rxh9-q8f5.
- `pinrail items show` saves a work item's files in a folder of your own,
  `<temp>/pinrail-<uid>/items`, which other users cannot open. On Linux
  the files were saved in a folder under `/tmp` that every user shares.
- Only the Pinrail app can now act as you. Sending an agent a message,
  changing settings, projects or themes, and any decision, discard or
  work-item change made as you need a token that only the app's window
  holds, so another program on your computer can no longer do these in
  your name. The `pinrail` command still works as before.

## [0.6.0] - 2026-11-12

### Highlights

- **Work items.** Record the tasks that you and your agents work on, with
  sub-items and dependencies. Agents take the next one with `pinrail items`.
  [Read the post](https://pinrail.dev/blog/work-items/) or
  [the docs](https://pinrail.dev/docs/using/work-items/)
- **Projects.** Group repositories into a project, and group and filter the
  inbox and the sessions by it.
  [Projects](https://pinrail.dev/docs/using/projects/)
- **Sessions and questions for everyone.** Agents ask you questions with
  `pinrail ask` and report their progress with `pinrail status`. Both are out
  of Labs.
  [Read the post](https://pinrail.dev/blog/questions-statuses-and-notes/)

### Added

- Add work items, with sub-items and dependencies, on the new Work items page.
  Each repository numbers its items under a key prefix, such as `PIN-42`.
  Agents add, take and close them with `pinrail items`.
- Link reviews and questions to the work items they are about. They belong to
  the item the agent holds, or to those it names with `--item`.
- Open a work item in a panel beside the list, with its sub-items, reviews,
  comments and files. Drag an item to make it a sub-item, or to move it to
  another project or repository.
- Put work items on hold, queue them for agents to take first, and attach
  files to them.
- Add a work item from any page with ⌘⇧C. Type `#` in an item's text to link
  other items.
- Show in a session's thread the changes and comments its agent made on work
  items.
- Open the Work items page from the menu bar icon's menu.
- Save a work item's files to a temporary folder with `pinrail items show`,
  which prints the path of each.
- Add projects, which group repositories on the new Projects page. A project
  has a name, a description, and an avatar with a colour and an emoji or
  letters.
- Group the inbox, the sidebar's sessions and the Sessions page by project,
  and filter them and the history by a project or a repository.
- Go to the projects, create one, or show a project's reviews from the command
  palette.
- Delete a review, with every round of it, from the history, its header or the
  command palette.
- Delete a repository, with its reviews, questions and sessions, from the
  Projects page.
- Press `/` to search the Projects page and the official plugins in Settings,
  and fold every group with **Collapse all**.
- Show a **Clear filters** button in the sidebar while a filter hides
  sessions.
- Keep a page's filters when you leave it and come back.
- Find text in a session's thread with ⌘F.
- Suggest the reply the agent expects with `pinrail ask --suggest-reply`. Tab
  takes it.
- Send a file with a question with `pinrail ask --attach`.
- Go to the Inbox, Sessions, Work items and Projects pages with ⌘1 to ⌘4.
- Show a fenced `diff` block as a diff view in questions, notes and work
  items.
- Send anonymous usage data and crash reports, once you answer the notice in
  the inbox. They never contain what you review. Turn either off in Settings ›
  Privacy or with `DO_NOT_TRACK`, and see exactly what is sent with **Show
  what is sent**.
  [Usage data and crash reports](https://pinrail.dev/docs/using/privacy/)

### Changed

- Sessions and questions are out of Labs and always on. Agents can ask
  you questions with `pinrail ask` and report their progress with
  `pinrail status`, and the Sessions page and the sidebar's sessions
  show their threads. Update the Pinrail skill in Settings › Agents, so
  your agents know these commands.
- Reads from the database no longer wait for a write or for another slow
  read, so the app and the CLI answer at once while a large list loads.
- The app and plugin views have the system's own scrollbars. On macOS
  they are thin, drawn over the content and shown only while it
  scrolls, as your scroll bar setting says, so a list's width no longer
  changes when it starts to scroll.
- The keyboard shortcuts dialog lists the keys in sections, those of the
  page you are on first. Show all shortcuts lists the others, and a search
  looks through every section.
- The inbox's layout is kept in the settings, so every window shows the
  same one.
- Where the inbox, the history and the Sessions page said "project" for
  a repository, they now say "repository".
- The history's star moved into the **…** menu at the end of each row. A
  starred round still shows its star.
- The inbox's Pending and New rounds tabs count what the filters show,
  and its title reads "3 of 11" while a filter is set.
- J and K move the focus to the row they highlight, so a screen reader
  reads it, and wrap around at the ends of every list. Closing the side
  panel puts the focus back where it was.
- A submenu stays open while the pointer moves toward it across other
  rows.
- Search and filter fields no longer complete, correct or capitalise what
  you type.
- The list plugin's warning about undecided items says how many of them
  have a note, which is not sent.

### Fixed

- The Sessions page and the history say why when their list cannot be
  loaded. They showed an empty list.
- Esc pressed the moment a review opens beside the list closes it. On a
  busy computer, the key could be lost while the review was loading.
- In a narrow window, a review or a session opened beside the list covers
  the whole list. It covered only part of it, with the list showing
  beside it.
- Choosing a filter or a display option closes the Filter or Display
  options menu, in the inbox, the Sessions page and the Work items page.
- The text of a session's thread, such as statuses, notes, messages and
  questions, can be selected and copied.
- The app shows every change made while it was disconnected, such as
  while the computer slept. After more than 1000 changes, the inbox,
  sessions and counts could miss some until the app was reloaded.
- A page that fails to load now shows the error and a Reload button,
  and the sidebar and the other pages stay usable. An error on one page
  used to leave the window blank.
- A theme file saved twice in quick succession now shows its last
  colours. An earlier version could stay.
- `pinrail` stops quietly when the program reading its output exits,
  such as `head`, as other command-line tools do.
- `pinrail ask --data` refuses a question that is not an object with an
  error, rather than stopping with an internal error.
- `pinrail status` and `pinrail open` answer in JSON with `--json` or
  `PINRAIL_JSON=1`, and `pinrail status` filters terminal control
  sequences out of the person's messages, as the other commands do.
- `pinrail wait`, `pinrail ask` and `pinrail submit --wait` refuse a
  `PINRAIL_TIMEOUT` that is not a whole number of seconds, such as `10m`.
  Such a value meant no time limit.
- A long reason for a withdrawn review now wraps at the width of the
  review cards in a session's thread.
- At the large interface size, menus, selects and tooltips open next to
  their button rather than off to the side.
- The app shows a setting changed from the command line or another
  window while it is saving a change of its own.
- On a session's page, what you click in the thread stays in place when
  the side panel opens or closes beside it.
- A note that shows `attachment:` links inside code, as an example, is no
  longer refused for files it does not carry.
- A note or work item whose `attachment:` link has a malformed escape,
  such as `%E0`, no longer blanks the app's window.
- Settings no longer tells AppImage users to install the CLI again after
  updating Pinrail. The app updates the installed copy when it starts.
- A value in `settings.json` that the app does not accept, such as a typo
  or a value from a newer Pinrail, stays in the file when the app saves
  another setting. The app still uses the default in its place.
- `history.keep_days` takes at most 36500 days. A much larger value set
  through the API or in `settings.json` stopped the app from deleting
  old history and expired reviews until it restarted.
- Esc pressed as soon as What's new opens closes it.
- Moving quickly from one review to another after a plugin update no
  longer brings back the review you left.
- **Restart to update** can be tried again after the install fails, such
  as when Pinrail runs from its disk image. It used to answer that no
  update was downloaded until the app was restarted.
- A block of code in a question's explanation, such as a diff, wraps its
  long lines inside the question, set apart as in a note.
- With a review open beside a session's thread, ⌘Enter, ⌘D and the
  answer keys act on the review, unless the focus is in the thread. They
  also sent or declined the session's waiting questions.
- ⌥↑ and ⌥↓ move the caret in a text field, and do nothing with a dialog
  open, rather than switching to another waiting review.
- Esc in the search field of the inbox, the Sessions page or the
  Projects page leaves the field and keeps the search, so the page's keys
  act on the results.
- Find in a plugin's view now finds text across the space between two
  styled words, such as **bold** followed by _italic_.
- A long session's thread opens at its newest message at once, and stays
  there as its images load.
- The Enter that confirms text typed with an input method, such as
  Japanese or Chinese, no longer submits the field, such as the command
  palette or a search.
- When an agent asked several sets of questions, Send now also sends the
  other sets whose questions are all answered. Answers picked in another
  set were left unsent.
- The app connects within a moment of starting. It showed Reconnecting
  for a few seconds when its window loaded before its server.
- A session's thread shows what its agent sent while the app was still
  connecting, such as a comment written as the app started. It showed it
  only once something else reloaded the thread.
- Two sessions in one repository that ask the same question each get
  their own question. The second session's thread showed nothing, and the
  answer went to the first.
- After the app reconnects, a session's thread shows the messages sent
  to it while the app was disconnected.
- Enter on a list row opens it once, so Back closes the side panel at
  the first press.
- A menu near the bottom of the window opens above its button, and the
  sidebar's submenus stay inside the window.
- In a narrow session thread, such as beside an open review, names and
  times no longer break over several lines.
- The chat box no longer hides the end of a session thread's scrollbar.
- The change-map and code review plugins send a comment that was typed
  but not added, and the code review plugin a rejection's reason that
  was not saved. A review could go back approved without them.
- The change-map plugin shows the review as read-only once it is sent,
  and clears the comment field when another part is selected.
- The code review plugin no longer shows the `diff --git` and `index`
  lines of a `git diff` as part of the diff.
- The image plugin keeps the regions drawn in a draft when the review is
  sent before its images have loaded.
- The markdown plugin limits a comment to the lengths the app accepts.
  A very long comment or quote made a decision the app refused.

### Security

- Updated rustix, whose extended attribute functions could mark unwritten
  memory as initialized when given an empty buffer (RUSTSEC-2026-0486).
- Updated rusqlite, whose bundled SQLite could return uninitialized
  memory when it opened a database with a crafted `-wal` file
  (CVE-2026-119375).
- A review's preview page in the browser asks before it opens a link
  that the plugin's view requests. It opened any web or email address,
  which could carry the review's content to another site.
- Updated the markdown plugin's Mermaid, DOMPurify, KaTeX and markdown-it
  for advisories, a critical one in DOMPurify among them.
- The code review plugin shows the change's link only for an `http` or
  `https` address. A `javascript:` link could run script in the view.

## [0.5.0] - 2026-11-04

### Highlights

- **Questions from your agents.** An agent asks with `pinrail ask`, and you
  pick a choice or answer in your own words.
  [Answering questions](https://pinrail.dev/docs/using/reviews/#answering-questions)
- **Sessions.** Each agent session has a thread with its questions, reviews,
  statuses and notes.
  [Read the post](https://pinrail.dev/blog/questions-statuses-and-notes/)
- **Themes.** Choose a theme for dark and one for light, or add your own as a
  JSON file. [Themes](https://pinrail.dev/docs/using/themes/)

### Added

- Themes. Add a theme as a JSON file in the themes folder, and choose a
  theme for dark and for light in Settings or in the command palette.
  Plugin views follow the theme.
- Add the Nord, Dracula, Catppuccin Mocha, Catppuccin Latte and Solarized
  Light themes.
- Settings › Labs, with features still in the works, each off until you
  turn it on. Questions and sessions are the first: while they are off,
  the sidebar lists the reviews that wait and the projects, the app
  refuses `pinrail ask` and `pinrail status`, and the skill leaves them
  out.
- Add a button to copy the session id in a session's header.
- The Help menu links to the documentation and the blog.
- `pinrail status` prints the current stage, or says that no stage is open.
- `pinrail ask` asks you one or more questions and prints your answers.
  Each question can offer choices, ask for yes or no, or take an answer
  in words, and you answer in the app.
- Questions open in a thread of the agent's session, beside its earlier
  questions and reviews. Pick a choice or answer in your own words, add a
  note to an answer, and comment on all the questions at once.
  A revised review stays where it was first sent and names its round,
  and a line marks where each later round was sent.
- A session's thread shows a line when the agent withdraws a review, with its
  reason. The line leads to the review.
- Links in the statuses an agent reports open in your browser, and links
  to this computer in a session's thread open too, such as a dev server.
- A Sessions page lists the agent sessions that asked you questions or
  sent reviews, those waiting for you first.
- The sidebar lists every session that is not archived under its
  repository, with what waits under the session that sent it. A mark on the
  agent's icon shows a session that works or has finished, and a menu
  groups, orders and filters the sessions.
- Drag the sidebar's edge to resize it. Pinrail remembers the width.
- Hide the session's details beside its thread with the header's button
  or ⌘⇧B, and drag their edge to resize them.
- The markdown plugin can hide its comments with the button at the right
  of its header, so the document takes their width.
- Questions in the inbox are marked apart from reviews.
- A question's text can use inline Markdown, such as `code` and **bold**,
  which the thread shows formatted.
- `pinrail status` lets an agent say what it is doing. Its statuses show
  in the session's thread between its questions and reviews, and the
  newest shows on the Sessions page.
  `pinrail status --start` names the stage of work the agent starts,
  which becomes the session's title. The session details list its latest
  8 stages and fold the earlier ones.
  `pinrail status --note` sends a note: a message in Markdown, with files
  such as a chart or a log, that shows in the thread and asks nothing.
- Code in a note or a question's context is highlighted when it names its
  language.
- The session details show the project, the branch and the folder the
  agent works in. The CLI now sends the folder with every review.
- The Sessions page opens a session's thread in the side panel, as the
  inbox opens a review.
- The Sessions page filters the sessions by project.
- A review sent from a session links to the session's thread from its
  header. On the session's page, a review opens in a side panel beside
  the thread. A review opened as a page from the session names the
  session in its breadcrumb, and deciding it returns to the thread.
- Archive a session from its header, its row on the Sessions page or
  with E. Show archived lists archived sessions with the others, and new
  activity from the agent brings a session back.
- The command palette finds the stages agents started, and opens the
  session's thread where a stage started.
- Star a review to find it again later, from its header, with ⌘⇧S, or
  from its row in the inbox. The inbox's star filter lists the starred
  reviews.

### Changed

- The history moved to a History tab in the inbox, with the same rows and
  filters as the other tabs. ⌘⇧H opens the tab.
- The `pinrail` skill tells agents to ask their questions through Pinrail
  with `pinrail ask`, not in the chat, and to report their progress with
  `pinrail status`.

### Fixed

- Pressing ⌘B twice in quick succession hides the sidebar and shows it
  again, and the next start keeps it shown.
- A change made as the app starts, such as ⌘B, no longer resets the other
  settings, which could open the setup again.

## [0.4.1] - 2026-10-24

### Added

- The markdown plugin has a Changes view for a new version of a document.
  It shows what changed since the previous round, with the changed words
  marked and the unchanged lines folded. Your previous comments appear
  at their place, marked by whether their lines changed, so you can
  check how they were addressed without reading the document again.

### Changed

- The official plugins share one comment field: a box with the text,
  the microphone and the add button at its end. Once the text wraps,
  the buttons move to a row under it, with the keys that add the
  comment and start a new line.
- A saved comment in the official plugins has edit and delete buttons
  at the right of its header, shown while the pointer is over it or the
  focus is in it.
- Comment fields in plugin views that use the SDK's comment field have
  spell checking, autocorrection and automatic capitals off.
- In the markdown plugin, the comments panel shows this round's and the
  previous round's comments in two tabs.

### Fixed

- Going back from the side panel now closes it after two reviews were
  clicked in quick succession, in the inbox and in the history.
- Fix plugin views that compare with the previous round, such as the
  image plugin's comparison, in the app. They now receive the previous
  round with its payload.

### Security

- Updated tokio, whose `AsyncFd` constructors accepted a file descriptor
  the caller might not own.

## [0.4.0] - 2026-10-21

### Highlights

- **The change map.** Review a pull request as a diagram of the parts it
  touches, with each part's diff and screenshots.
  [Read the post](https://pinrail.dev/blog/review-the-architecture-first/) or
  [the docs](https://pinrail.dev/docs/plugins/change-map/)
- **Plugins that teach your agents.** A plugin can carry a skill, which
  Pinrail adds to your agents once you turn it on.
  [Plugins with a skill](https://pinrail.dev/docs/using/installing-plugins/#plugins-with-a-skill)

### Added

- A plugin can ship a skill of its own in a `skill/` folder, which
  Pinrail writes into each connected agent's `pinrail` skill under
  `plugins/<name>/`, and the `pinrail` skill names the plugins that have
  one. Installing, updating or removing a plugin rewrites the connected
  agents' skills. Every plugin's skill is off until you turn it on in the
  plugin's details in Settings › Plugins, where you can also open the
  skill's folder to read it, or with `pinrail plugins install
--allow-skill`. A plugin's row shows whether its skill is on.
- `pinrail plugins skill <name>` prints a plugin's skill, or a file it
  names, for an agent without the `pinrail` skill installed, and
  `pinrail plugins` says which plugins have one.
- The change map plugin, `change-map`, among the official plugins. It
  shows a code change, such as a pull request, as a diagram of the parts
  it touches and how they interact, with each part's diff, screenshots
  before and after or recordings of the interface, and optional sequence
  and state diagrams. Comments go
  on any of them. Its skill tells your agents how to build a map from a
  change. Install it in Settings › Plugins.
- The history opens a review in a panel beside the list, as the inbox
  does. J and K step through the history from it. _Settings › General ›
  Opening a review_ applies to both.
- _Settings › Agents › Update skills automatically_ updates the skill of
  each connected agent when Pinrail starts, after an update of Pinrail
  changed it. It is off by default.
- Support for Hermes Agent. Settings › Agents installs the `pinrail`
  skill to `~/.hermes/skills`, and reviews submitted from Hermes Agent
  show its name and icon.
- Plugins can copy to the clipboard. A plugin that declares the
  `clipboard` capability can copy the text or images of a review, and the
  app shows a notice for each copy.

### Fixed

- The inbox beside the side panel fits its width. A narrow list hides
  each review's plugin and the sort order, and a review's details no
  longer run into its plugin's name.
- In the inbox, the outline of the review under the pointer no longer
  runs over the review open beside it.
- Discarding the review open in the side panel opens the next one, as a
  decision does, whether from the review or from its row in the inbox.
- The keyboard shortcuts dialog lists the keys of the plugin open in the
  side panel, as it does for a review open on its own page.
- Dictation fills text fields in plugin views built with React, so a
  button that waits for text, such as Add comment, is enabled as you
  dictate.

### Security

- Updated rustls-webpki and webpki-roots, which could trust certificates
  from the distrusted emSign authorities, and markdown-it, which could
  take quadratic time to parse some Markdown.

## [0.3.0] - 2026-10-19

### Highlights

- **Reviews beside the inbox.** A review opens in a panel next to the list,
  and J and K move through the list from it.
  [The inbox](https://pinrail.dev/docs/using/inbox/)
- **More agents.** The Pinrail skill installs for Amp, Augment CLI, Cline,
  GitHub Copilot CLI, Goose, Kiro CLI and Pi.
  [Supported agents](https://pinrail.dev/docs/agents/supported/)
- **Dictation.** Speak your note to the agent in the macOS app.
  [Deciding a review](https://pinrail.dev/docs/using/reviews/#deciding-a-review)

### Added

- Support for Amp, Augment CLI (Auggie), Cline, GitHub Copilot CLI,
  Goose, Kiro CLI and Pi. Settings › Agents installs the `pinrail` skill
  in each agent's skill folder, and reviews submitted from these agents
  show the agent's name and icon.
- What's new: the first time a new release starts, Pinrail shows a few
  cards about what changed, one at a time, each with a screenshot and a
  button that opens the change. A release without notes shows nothing,
  and a fresh install starts counting from the release it installed. The
  newest notes open again from Settings › About, Help › What's New in
  Pinrail and ⌘K.
- Pinrail records whether a decision or a discard was made in the app,
  with `pinrail decide` or `pinrail discard`, or by another program
  through the API, and in which agent session. The review page, the
  history, `pinrail show` and the decision an agent receives say so when
  it was not made in the app. The review page warns when the agent
  session that submitted a review also decided it.
- The history shows who withdrew or discarded a review and how, with the
  reason they gave in a tooltip. Pinrail records the agent that withdrew
  a review, as it does for a discard.
- In the macOS app, the note to the agent can be dictated: the
  microphone in the note box turns speech into text as you speak, in
  your system's language. macOS asks once for access to the microphone
  and to speech recognition.

### Changed

- Settings › Agents groups the agents into connected, not connected and
  not found, and sorts each group by name. The agents not found are
  folded away. The setup wizard also lists the agents it found by name.
- Pinrail installs its skill to OpenCode's and Grok CLI's skill folders,
  `~/.config/opencode/skills` and `~/.grok/skills`, even when Claude Code
  or Cursor already has it.
- An app update now updates the installed official plugins to the
  versions it carries, when Pinrail starts. Until now, Settings › Plugins
  offered each update and waited for you to apply it. Reviews keep the
  version they were submitted to.
- A plugin can no longer declare J or K as shortcuts. They are the
  app's keys for moving through the inbox, and `pinrail plugins check`
  refuses a manifest that declares them. The official plugins move
  between items with N and P instead.
- The inbox opens a review in a panel beside the list. The panel opens
  the review as a page when the view needs more room, closes with its
  button or Esc, and moves on to the next review after a decision. J
  and K step through the list from it, while the view has the keyboard
  too. _Settings › General › Opening a review_ switches back to opening
  reviews as a page.
- Esc closes the inbox's panel from inside the review's view too. When
  the view has something of its own open, such as a comment, the first
  Esc closes that and the next closes the panel. A plugin that uses Esc
  no longer stops it from closing the panel.
- J and K go round at the ends of the inbox: J on the last review goes
  to the first, and K on the first to the last, in the list and in the
  panel.
- The official plugins fit a narrow frame, such as the inbox's side
  panel. Their sidebars, such as the code review's file tree and the
  Markdown review's outline and comments, open as drawers over the
  review, and their headers and controls rearrange to leave the content
  the width. The image review's notes fold away, and the code review has
  arrows for the next and previous proposal.
- Only a decision or a discard made in the app is recorded as yours. One
  made with `pinrail decide` or `pinrail discard` is recorded as made by
  the agent the command runs under, if any, and one made through the API
  by the name the program gives, if any.

### Fixed

- On Linux, an update of the AppImage reliably updates the copy of the
  `pinrail` command it installed. The check that the copy is the
  `pinrail` command could fail when the file had just been written.

## [0.2.0] - 2026-10-12

### Highlights

- **Find in a review.** ⌘F, or Ctrl+F on Linux, searches the text of any
  plugin's view. [Reviews](https://pinrail.dev/docs/using/reviews/)
- **Highlighted diffs.** The code review plugin highlights the syntax of diffs
  and suggested changes.
  [Code review](https://pinrail.dev/docs/plugins/code-review/)

### Added

- ⌘F (Ctrl+F on Linux) opens a find bar on a review that searches the
  text of the plugin's view and highlights every match. Enter and
  Shift+Enter move between the matches, and Esc closes the bar. It works
  in every view that uses the plugin SDK, with no change to the plugin.
- The code review view highlights the syntax of the diff, of suggested
  changes and of code blocks, in the language of each file. If you
  installed code review, update it to 1.1.0 in _Settings › Plugins_.

### Changed

- ⌘D (Ctrl+D on Linux) discards a review, from its row in the inbox or
  from the review itself, including while the plugin's view has the
  keyboard. It replaces D, which worked only in the inbox. A plugin that
  declares ⌘D as one of its shortcuts no longer receives it.

### Fixed

- A review created while the app was loading the inbox no longer
  disappears from the inbox until the app is reloaded.

## [0.1.3] - 2026-10-09

### Fixed

- A review's notification closes when you open the review in the window
  or it stops waiting. On Linux, notifications stayed in GNOME's list, and
  Ubuntu Dock kept counting them on the app's icon.
- On Linux, the menu bar icon is white, so it can be seen on GNOME's dark
  top bar.

## [0.1.2] - 2026-10-07

### Changed

- `pinrail plugins new --playwright` takes the plugin SDK from npm, as
  `pinrail-sdk`, rather than from the tarball on the SDK's GitHub release.

### Fixed

- On macOS 26, the button that shows and hides the sidebar no longer
  touches the window's close, minimize and zoom buttons.
- The button that shows and hides the sidebar stays at the top when the
  sidebar scrolls.

## [0.1.1] - 2026-10-07

### Changed

- A review's _Discard_, _Copy decision as markdown_ and _Maximize_ buttons
  are at the right of the review's header, beside its status, rather than
  in the window's top bar.

### Fixed

- In a window too narrow for the sidebar, the page now takes the whole
  width, and the window's buttons no longer cover the top bar on macOS.

## [0.1.0] - 2026-10-07

Initial version of Pinrail.

[0.9.2]: https://github.com/forgeplane/pinrail/releases/tag/v0.9.2
[0.9.1]: https://github.com/forgeplane/pinrail/releases/tag/v0.9.1
[0.9.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.9.0
[0.8.1]: https://github.com/forgeplane/pinrail/releases/tag/v0.8.1
[0.8.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.8.0
[0.7.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.7.0
[0.6.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.6.0
[0.5.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.5.0
[0.4.1]: https://github.com/forgeplane/pinrail/releases/tag/v0.4.1
[0.4.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.4.0
[0.3.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.3.0
[0.2.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.2.0
[0.1.3]: https://github.com/forgeplane/pinrail/releases/tag/v0.1.3
[0.1.2]: https://github.com/forgeplane/pinrail/releases/tag/v0.1.2
[0.1.1]: https://github.com/forgeplane/pinrail/releases/tag/v0.1.1
[0.1.0]: https://github.com/forgeplane/pinrail/releases/tag/v0.1.0
