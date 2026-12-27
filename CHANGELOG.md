# Changelog

All notable changes to the Pinrail app are recorded here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
Changes are grouped by kind. An _Unreleased_ section is added while changes
wait for a release, and takes the version's name when it is tagged.

The `pinrail` command ships inside the app and carries the app's version.

## [0.9.0]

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

### Added

- Run agents and terminals on remote Windows hosts, on x86-64 and ARM64. Add
  one with SSH or by pairing it with a code, and connect to it directly
  over Tailscale or the local network.
- Add an install script for Windows. Run
  `irm https://pinrail.dev/install.ps1 | iex` in PowerShell to install the
  app and the `pinrail` command. With `-Server`, it installs what a host
  paired with a code needs.
- Add `--host` to `pinrail start`, which starts an agent on a remote host.
- Show in Settings › Hosts which computer is using a remote host, and since
  when. Take over now asks first and says how many agents run there. The
  computer that lost the host can take it back.
- Show the terminals open on each host in Settings › Hosts, and close one
  or all of them. Click a terminal to show it in the terminal panel.
- Set up the agents found on a remote host when you add it, and list each
  agent's remote hosts in Settings › Agents. **Update all** also updates the
  agents on remote hosts.
- Show the remote host a session runs on as a badge beside the session's title.
  Click it to open the host's page. While the host is not connected,
  the badge says why, and a click shows the step that failed.
- Add `pinrail resume`, which resumes a stopped session from the command
  line, as Resume in the app does. The session keeps its handle, so an
  agent can give the agents it started more work.
- Add `pinrail browser a11y`, which checks the accessibility of a shared tab
  or of one element with axe-core. It reports problems such as low contrast,
  missing labels, wrong roles and focus order, with how to fix each one.
- Show the host of each agent that runs on a remote one in `pinrail runs`.
  `pinrail runs --json` gives its name as `host_name`.
- List the computers paired with a remote host in Settings › Hosts, and unpair
  the ones that should no longer connect to it. The list shows once a
  second computer is paired.
- Connect to a remote host directly, without SSH, over Tailscale, the local
  network or a VPN. Choose the address under **Route** on the host's
  page in Settings › Hosts. Pinrail uses SSH when the address cannot be
  reached, switches back to the direct connection once it works again,
  and shows which way each host is connected.
- Add a remote host without SSH by pairing it with a code. In Settings › Hosts ›
  Add a remote host, **Pair with a code** shows the two commands to run on the
  host. Paste the link they print, and confirm on the host that both
  show the same code. A service on the host starts Pinrail's host there.
- Keep open terminals running when the connection to their host drops for
  a moment or switches to a faster route. They no longer reconnect.
- Search across Settings with `/` or the search field in the sidebar.
  Choose a result to open its page and highlight the setting.
- Add workspaces, such as Work and Personal, which group projects and
  repositories. The switcher at the top of the sidebar, ⌃1 to ⌃9 and the
  command palette select one, and the inbox, the sidebar, the Sessions
  page, the history and the Work items page then show its work alone.
  Each workspace opens on the page you last had open in it. You manage
  workspaces in Settings › Projects, where a workspace can stay quiet
  while another is selected.
- Add a Hosts page to Settings that lists the machines Pinrail starts
  agents on. You can add a remote host from your SSH config or by its SSH
  destination, which Pinrail checks before adding it, and rename or
  remove it. A host added by its IP address is named after its
  machine. Each host has an icon for its system, and **Change icon** in
  its menu gives it another, such as a cloud or a GPU. The hosts are
  listed with what runs on each, or what is wrong, beside the page of
  the selected host. The page lists the sessions that run there, its
  agents, its connection and its paired devices. While a host is set
  up or cannot be used, the page shows the steps that make it ready,
  with the button for the current one. A host that needs a password or
  a two-factor code shows **Log in**, which opens a terminal on its page
  where you log in once. **Install** puts Pinrail on a Linux or Windows
  host, or on a Mac with the same kind of processor, and shows its
  progress.
  **Upgrade** updates it to the app's version. **Reinstall** on its page
  installs the same version again, and **Uninstall Pinrail** stops what
  runs on the host and deletes Pinrail there. Once Pinrail is
  installed, the app connects to the host, and the page shows whether
  it is connected, or when it tries to reconnect. A connected host
  lists its agents, and **Connect** connects each one so that it reports
  its status to Pinrail. Agents that Pinrail starts on a host can run
  the `pinrail` command there. Their statuses and hook reports reach the
  app in order once a dropped connection is back. A session on a host
  shows the host's name in the sidebar, its header and its details,
  and its header says when the host is not connected. **Agents** lists
  the agents on a connected host and sets them up, so that they report
  their status and have the Pinrail skill, also when you start them
  yourself over SSH. Their skills follow the app's. Pinrail turns on
  lingering on a Linux host, so that its agents keep running after you
  log out, or shows the command to run when the host refuses. **New
  session** has a **Host** choice: pick a host, and the folder picker
  offers its recent folders, and the ones its agents worked in before,
  and completes a typed path, such as `~/code`, from the folders on the
  host. Files you attach to a message for a session on a host are
  uploaded to the host, and the message names their path there. The
  connection to a host is compressed, and typing stays responsive
  while a file uploads. Agents installed in `~/.local/bin` on a host,
  as Claude Code's installer puts it, are found there. Agents on a
  host can still run `pinrail` commands after Pinrail's host there is
  upgraded or restarted.
- Show how much is left of your agents' subscription limits. The new
  button beside Settings in the sidebar lists the limits of Claude Code,
  Codex, Antigravity CLI and Grok CLI, with the time until each one
  resets. The button turns amber when 20% or less of a limit is left, and
  red when nothing is left.
- Add a panel for your own terminals, at the bottom of the window. ⌘J
  shows and hides it, and ⌘T opens a terminal in the folder of the session
  or review you look at. The menu beside **+** opens one in another folder
  or on a remote host, and **Open terminal here** in a session's menu opens one
  in the session's folder. The terminals keep running while the panel is
  hidden, and when Pinrail updates.

### Changed

- Archive the sessions that a session started when you archive it, and stop
  their agents.
- Move the running agents to Settings › Hosts and remove the Running agents
  page. The page of each host lists its sessions, with Stop for each and
  Stop all.
- Show Settings as a page that fills the window. Press Esc or Back to the
  app to return.
- Rename **Remove** to **Disconnect** on a connected agent in Settings ›
  Agents, and **Update agents automatically** to **Connect agents
  automatically**, which also connects the agents on a remote host you add.
- Show connected browsers in order of recent activity in Settings. Expand
  a browser to see its permissions or remove it.
- Group the Settings sidebar into Preferences, Workspace, Agents & tools
  and System. General now separates closing and quitting from startup.
- Scroll only the sessions in the sidebar. The workspace switcher, the pages
  and the settings button stay in view.
- Show **Send feedback** as an icon beside the settings button.
- Include your terminals when you quit Pinrail. The dialog lists those in
  which a program runs, and stopping the agents also closes the
  terminals. The setting is now **Quitting with agents or terminals
  running**.
- Move the Projects page into Settings. Open it with ⌘4, or with Manage
  projects… at the end of the Project or repository filter. You create
  and edit projects, and change a repository's key prefix, in place in
  the list.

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

## [0.8.1]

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

## [0.8.0]

### Highlight: the browser extension

Pinrail now has an extension for Chrome and other Chromium browsers. It
brings your sessions into the browser beside the page you are building,
lets you point an agent at elements on the page, and lets the agent read
and act in the tabs you share with it. Get it at
[pinrail.dev/browser](https://pinrail.dev/browser), and read
[The browser extension](https://pinrail.dev/docs/browser/) to set it up.

- See your sessions in the browser's side panel, beside the page you
  are developing. Message an agent, watch and type into its terminal,
  answer its questions, start and resume agents, and add work items.
  The number on its icon counts the sessions that need you.
- Pick elements on a page with the browser extension, or drag over a
  region, and send them to an agent with your message. The agent gets
  each element's selector, your comment, its component and source file
  in a development build, and a screenshot with each pick numbered.
  Picking stays on until you press Escape or click **Pick** again, and
  a bar on the page lists its keys. Pick numbers count across a
  session. The **Picks** tab lists the
  picks sent from the page, and after a change **Check again** shows
  each element as sent and as it is now, and whether it changed.
- Connect a browser to Pinrail from the extension. The app asks you to
  compare a code and to choose what the browser may do, and
  **Settings › Browser** lists the connected browsers, which you can
  remove.
- Share a browser tab with one or more sessions from the Pinrail browser
  extension. Each session's agent reads the tab's console messages,
  network requests, elements, styles and screenshots with
  `pinrail browser`. The session's header shows the shared tabs in a
  chip, with the icon of a page's framework, and its menu stops sharing
  each one. Chrome shows its debugging bar only while a command
  runs, unless you turn on full capture for the browser's own messages
  and response bodies.
- Share a tab read only, with actions, or for full debugging from the
  **Share** button's menu. The button shares with actions by default
  and then offers the way you last shared each site, and the panel warns
  when actions are allowed on a site that looks like production.
- Choose how a session started from the side panel shares the tab
  beside it, from a menu under the task. It offers the same ways as the
  **Share** button, and **Don't share**.
- Let an agent slow a shared tab's network or CPU with `pinrail browser
throttle`, such as to Slow 4G or offline, when actions are allowed. The
  side panel shows what is slowed, with **Stop**.

### Added

- Name another session in a message by typing `@`: the list shows the
  sessions whose agents still run above the reviews. A named session shows
  as a pill with its name and state, and the agent can read it and send it
  a message with `pinrail session show` and `pinrail send`.
- Agents can report a problem they hit with Pinrail, or an idea for it,
  with `pinrail feedback`. The report waits in your inbox, where you can
  edit it and send it to the Pinrail team. Settings › Privacy can send
  reports without asking, or turn them off.
- Add `--handle` to `pinrail start`, which gives the session a handle that the
  agent that started it can use in place of its run in `pinrail send`,
  `session`, `output` and `stop`.
- Add a Running agents page to Settings that lists every agent running in
  the terminal host. You can open each agent's session, stop it, or stop
  them all.
- Pin a session with **Pin** in its menu to keep it at the top of the
  sidebar, in a **Pinned** group. The browser extension lists pinned
  sessions first too.
- Install Pinrail on macOS or Linux with
  `curl -fsSL https://pinrail.dev/install.sh | sh`. The script checks each
  download against the release's checksums, then installs the app and the
  `pinrail` command. On Linux it installs the `.deb` or `.rpm` package, or
  the AppImage.
- Correct a comment on a work item with `pinrail items comment --edit`.
  `pinrail items show` prints each comment's id and marks the edited ones.
- Show where a link in a session's terminal leads when you point at it.
- Link work item keys and review ids that an agent writes as inline code.
- Open the files that Antigravity CLI and Codex link in their replies.
- Recommend the code-review and markdown plugins in the setup, with list
  and feedback.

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

## [0.7.0]

### Added

- Add a Windows app, for x64 and ARM64. It installs for your account
  without administrator rights, and runs agents, shows notifications and
  installs the `pinrail` command as on macOS and Linux.
- Add `pinrail start`, `pinrail runs`, `pinrail stop` and `pinrail attach`.
  They start an agent in a folder, list the agents Pinrail started, stop
  one, and show an agent's terminal in your own terminal. They work while
  the setting `runtime.cli_control` is on.
- Find text in a session's terminal with ⌘F, and open a link in it with
  a ⌘-click. On Linux and Windows, use Ctrl+Shift+F and a Ctrl-click.
- Show several work items with one `pinrail items show`. `--brief` prints
  only each item's key, title, status, parent and description.
- `pinrail agents` lists the agents connected to Pinrail that it can
  start, with their versions.
- `pinrail session show` prints a session's state, its current stage and
  last status, what waits on you, and the notes of its latest stage.
- `pinrail session wait` waits until a session is finished or idle, needs
  you, or has stopped, then prints it.
- `pinrail send` sends a session a message, as you do from its thread.
  With `--wait`, it waits for the agent to act on the message.
- `pinrail start --wait` waits until the agent has worked on its first
  prompt, and `--name` names the new session.
- `pinrail session outline` lists a session's stages with what each
  holds, and `pinrail session show --stage` prints the thread of the
  stages you choose.
- An agent that starts another with `pinrail start` is recorded as its
  parent. The new session's thread names the parent session at its start,
  and above the first task and each message the parent sends, with the
  parent agent's icon. `pinrail runs --mine` lists the runs your session
  started.
- The sidebar lists the sessions an agent started under that agent's
  session, and the parent's row can hide them. Turn off **Nest started
  sessions** in the sessions menu to list them as rows of their own, with
  a badge that names the session that started them.
- A session's header names the session that started it, with a link to
  it. The header of a session that started others lists them, with their
  states.
- The thread of a session whose agent started other sessions shows a line
  for each session it started, each message it sent one, and each it
  stopped, with a link to that session.
- The Pinrail skill tells agents how to start other agents, wait for
  them and read what they did, and `pinrail docs delegating` prints a
  step-by-step guide. Update the skill in Settings › Agents.
- Attach files to the first message on the New session page. Paste or
  drop them into the message, or pick them with the paperclip button.
- Type `@` in a message to an agent to name a review. The list shows each
  review's agent, with Markdown reviews and the newest first. A review's
  ID in Markdown links to the review.
- The message box and the New session message show the work items and
  reviews you name as pills, with each one's status or plugin icon and its
  title. Sent messages show the same pills in the session's thread.
- An agent that Pinrail starts receives a short note before the first
  message you send it. The note tells the agent how to read, claim and
  report on work items. The session's thread shows only your message.
- Pinrail writes a log to `core.log` in its data folder, with requests that
  take half a second or more. Set `PINRAIL_LOG=debug` to log every request.
- Give each agent arguments for every start and resume from Pinrail, such
  as `--model opus`, in Settings › Agents. They may turn the agent's
  permission checks off, which its card then warns about.
- A welcome screen sets Pinrail up with one button. It shows the agents
  found on your computer, connects the ones you keep with their status
  reports on, installs the plugins you pick, and adds the `pinrail`
  command to your PATH. Its last screen suggests the folders your agents
  worked in and starts your first session.
- Press ⌘P to go to a session. The command palette opens on its Sessions
  filter, with the sessions that need you first and the current one
  selected. With nothing typed, ⌘K also lists the sessions that need you.
- Resume a session in another folder when its own was moved or deleted,
  with **Choose another folder…**.
- Press Up in a session's message box to recall the prompts and messages
  sent earlier in that session, and Down to go back to newer ones.
- Explain in the Terminal view why a session that Pinrail did not start
  has no terminal or Stop, and how to stop or resume it.
- Ask what to do with the running agents when you quit Pinrail: leave them
  running, or stop them first. **Quitting with agents running** in Settings
  › General sets the answer once for all.
- Add **Add and start** to the quick add. It adds the work item and starts
  an agent on it, and ⌥Enter does the same.
- Attach files to a message to an agent from its session's summary: paste,
  drop or pick them in the message box. The agent receives each file's path
  after your text.
- Show the files attached to a message, and the images an agent attached
  to a prompt, as thumbnails and file badges in a session's thread.
- Paste screenshots and copied files into a terminal with ⌘V. Files copied
  in Finder paste their paths, and an image goes to the agent as if you
  pressed Ctrl+V.
- Drop files on a terminal to paste their paths.
- Let OpenCode read the files attached to a session without asking. To get
  it, press Update for OpenCode in Settings › Agents.
- Mark read updates in the inbox as done when you return to the inbox,
  after a day or after a week, with **Mark read updates as done** in
  Settings › General.
- Add a Notifications section to Settings. It holds the system notification
  settings, an inbox switch and a system notification switch for each kind
  of notification, quiet hours, and the muted projects and repositories.
- The inbox is one list of notifications, with the tabs **All**, **Waiting
  on you**, **Unread** and **History**. **All** shows what waits on you
  first: reviews, questions and agents that wait for a permission or an
  answer. Below it, **Updates** lists what agents did. The **Kind**,
  **Project or repository** and **Plugin** filters each take several
  values, and **Show done** lists the notifications marked done. Mark a
  notification read or unread with **U**, mark it done with **E**, and
  mark every one read with **Shift+U** or **Mark all as read**.
- Every row of the inbox has the same layout. An icon shows what the row
  is about, such as a work item, a session or a review. A badge on the icon
  shows what happened, such as added, commented, done or failed.
- Each row of the inbox says what changed since you last looked, such as
  "claude-code added this work item with 10 sub-items", "3 new comments",
  or the first line of an agent's last reply.
- Opening a work item or a session from the inbox shows it in the side
  panel beside the list, as a review already opens, so you stay in the
  inbox. **J** and **K** move the panel through every row.
- Mute a work item's or a session's notifications with the bell in its
  header. The bell unmutes them.
- The sidebar's **Inbox** entry shows how many updates are unread, after
  the number of notifications that wait on you.
- A button beside the **Parent** of a work item opens the parent item.
- Codex reports its status to Pinrail. Connecting it in Settings › Agents
  installs Pinrail's hooks and trusts them in Codex. Its sessions then
  show their turns, prompts and replies, and whether the agent is working,
  waits for a permission, or is finished.
- Codex can run the `pinrail` command from its sandbox. Connecting Codex in
  Settings › Agents also adds a rule to `~/.codex/rules/pinrail.rules` that
  runs `pinrail` outside the sandbox, so the command reaches the app.
- Antigravity CLI reports its status to Pinrail. Connect it in Settings ›
  Agents, and its sessions show their turns, prompts and replies, and
  whether the agent is working or finished.
- Start and resume Antigravity CLI sessions from Pinrail, and send them
  messages, which are typed into the agent's terminal.
- Grok CLI reports its status to Pinrail. Connect it in Settings › Agents,
  and its sessions show their turns, prompts and replies, and whether the
  agent is working, waits for a permission or an answer, or is finished.
- Start and resume Grok CLI sessions from Pinrail, and send them messages,
  which are typed into the agent's terminal.
- Copilot CLI reports its status to Pinrail. Connect it in Settings ›
  Agents, and its sessions show their turns, prompts and replies, and
  whether the agent is working, waits for a permission or an answer, or is
  finished.
- Start and resume Copilot CLI sessions from Pinrail, and send them
  messages, which are typed into the agent's terminal.
- Pi reports its status to Pinrail. Connecting it in Settings › Agents
  installs a Pinrail extension in Pi's extensions folder, and its sessions
  show their turns, prompts and replies, and whether the agent is working,
  waits for an answer, or is finished.
- Start and resume Pi sessions from Pinrail, and send them messages, which
  are typed into the agent's terminal.
- Cursor's CLI reports its status to Pinrail. Connect it in Settings ›
  Agents, and its sessions show their turns, prompts and replies, and
  whether the agent is working, waits for a permission, or is finished. A
  permission shows while you are not looking at its terminal.
- Start and resume Cursor's CLI sessions from Pinrail, and send them
  messages, which are typed into the agent's terminal.
- OpenCode reports its status to Pinrail. Connecting it in Settings ›
  Agents adds a Pinrail plugin to OpenCode's plugin list, and its sessions
  show their turns, prompts and replies, and whether the agent is working,
  waits for a permission or an answer, or is finished.
- Start and resume OpenCode sessions from Pinrail, and send them messages,
  which are typed into the agent's terminal.
- Start an agent on a work item from the item's panel. The new session
  gets the item's title and description as its task, and claims the item.
- A session that Pinrail runs has a **Split view** beside Summary and
  Terminal, with the summary above the terminal. Drag the divider between
  them to resize the summary; the size is kept for every session. Settings ›
  Terminal can open sessions in it.
- Delete a session from its menu in the sidebar or in its header. Pinrail
  stops its agent if it runs it, withdraws the questions and reviews that
  still wait, and gives up the work items it holds; decided reviews stay in
  History.
- Every session has a name of its own, an adjective and a chemical element
  such as **Careful Calcium**. A session with no stage yet shows it, and
  its details show it always. Click a session's name in its header to
  rename it. **Element tiles** in Settings › Appearance shows the
  element's tile in the session's header, with a card about the element
  on hover. **Show the periodic table** in the command palette shows which
  elements your sessions have found. Click an element to keep its card
  open. The first session to find a rare element announces it.
- Settings › Appearance chooses how tables look in messages, notes and
  work item descriptions: bordered, with lines between rows, or striped.
  **Table width** makes them fit their content or fill the full width.
- The Work items page searches the full text of the work items, best
  match first, and shows where each one matched. The button at the left
  of the search field, or ⌥T, switches to searching the titles only.
- `pinrail output <run>` prints the last lines an agent's terminal showed.
  With `--wait-for`, it waits until they contain a given text.
- `pinrail items search` finds the work items, open and closed, that match
  its words in their title, description or comments, best match first.
  Several phrasings of one question find more.
- `pinrail items add` lists the three work items most like the new one,
  and the Pinrail skill tells agents to search before they add an item.
- Typing `#` in the message box under a session lists the work items, as
  it does in a work item's comment or description.
- **Count sub-items at every level**, in Settings › Work items, makes a
  parent's progress on the Work items page count every work item under
  it, not only its own sub-items. A work item's panel and `pinrail items`
  show both counts when they differ.
- Each session in the sidebar has a menu, from the **⋯** button on its row
  or a right-click: archive it, mark it read or unread, copy its id, and
  stop or resume its agent when it runs in Pinrail.
- The terminal shows Nerd Font icons, such as those in prompts and file
  listings, without a patched font: Pinrail carries the symbols-only Nerd
  Font and loads it once a screen shows an icon.
- Settings has a **Terminal** section for the terminal of an agent that
  runs in Pinrail: its renderer, Option as Meta, the screen reader,
  clipboard writes, and the view a session opens in.
- **Show next item** in the Work items page's **Display options** marks
  each repository's next item with **Next**: the one `pinrail items next`
  gives an agent.
- The Work items page has **Fold all** beside the search field, which
  folds every parent, and **Unfold all** once they are folded.
- On the Work items page, a done or cancelled item starts with its
  sub-items folded. **Fold done parents** in Settings › Work items turns
  this off.
- The work items search finds an item by its number or key, such as
  `42`, `#42` or `PIN-42`, as does `pinrail items list --search`.
- Start and resume agents in Pinrail, which runs them in a terminal host
  that keeps them running after the app quits.
- A session whose agent runs in Pinrail has a **Summary** view and a
  **Terminal** view, which shows the agent's terminal and takes your
  typing. Ctrl+` or Cmd+Shift+T (Ctrl+Shift+T on Linux) switches between
  them, and each session remembers the view you used last.
- Pinrail can show what each Claude Code session is doing. Connecting an
  agent in Settings › Agents adds the `pinrail` skill and Pinrail's hooks
  together, and leaves your own settings as they are. Remove takes both
  away, and **Update agents automatically** keeps both up to date.
- Each session shows whether it needs you, finished a turn, is working,
  is idle or has stopped. The mark appears on the session in the sidebar
  and on the Sessions page, and a chip beside the session's title says
  what it waits on or how long it has worked.
- The sidebar's **Priority** sort lists the sessions that need you first,
  and the Sessions page has a **Needs you only** filter.
- A finished session counts as seen once you have had it open for a
  second. **Mark as unread** in the session header shows it as finished
  again.
- A stopped Claude Code or Codex session can be resumed in Pinrail with
  **Resume** in the session header, including a session you started in
  your own terminal.
- A Claude Code session still running in your own terminal can be opened in
  Pinrail with **Open in Pinrail**, after a warning that it starts a second
  Claude Code on the session.
- You can write to an agent from its session's thread. A message to an agent
  Pinrail runs is typed into its terminal as your prompt once the agent is
  idle, and the thread shows when it arrived. Any other agent receives the
  message the next time it reports a status.
- After the computer restarts, the Sessions page says which agents the
  restart stopped, with **Resume all** to resume them one by one.
- A session's summary shows a question the agent asks in its terminal, as
  it shows a permission, with **Open the terminal** to answer it.
- Clicking an image attached to a note or a question opens it in a pop-up.
  The arrow keys move between the images.
- Dim the inbox's rows while the next page loads.
- `pinrail items list --tree` without `--parent` shows every open work
  item with its sub-items.
- `pinrail items claim` claims a work item, and `pinrail items cancel`
  cancels one with a comment that says why. `pinrail items create` adds an
  item, as `items add` does, and `pinrail plugins show` describes a plugin,
  as `plugins describe` does.
- `pinrail show <id> --decision` prints only a review's status, the data
  of its decision and the person's note, as JSON.
- `pinrail sessions` lists the agents' sessions that Pinrail knows about,
  with their state, where they work and what each last reported.
- The Pinrail skill shows the commands for claiming, adding and cancelling
  work items, how to read a context from a file, pass several files and
  find a review, and when to name a work item with `--item`. Update the
  Pinrail skill in Settings › Agents for the new advice.
- `pinrail items list --parent <key> --tree` shows every level of
  sub-items under a work item. The Pinrail skill and the command's help
  show how to find work items with `--ready`, `--search`, `--parent` and
  `items show --brief`.
- In the change-map plugin, press / to go to the **Files** list with its
  filter focused, and use the up and down arrow keys there to open the
  file above or below. Shift+N and Shift+P open the next and previous
  file.

### Changed

- The `#` list of work items also offers done and cancelled items, after
  the ones still to do, and shows each item's current status.
- The `#` and `@` lists find more of what you type. A query can hold
  several words separated by spaces, and a number such as `133ign` goes
  on from the item's key into its title.
- Show what a working agent is doing in red, beside a mark aligned with
  the message box, with more words. A theme sets the red with the
  `working` colour key.
- Move **New session** under **Inbox** in the sidebar, and **Work items**
  above **Sessions**. ⌘2 now opens Work items and ⌘3 opens Sessions.
- On the Work items page, the arrow that shows or hides an item's
  sub-items now sits next to the item's status icon.
- A message to an agent that Pinrail started now waits until the agent has
  started, so it is not typed while the agent loads. After a minute, the
  waiting message shows **Type now**.
- Pick the agent you use most when you start an agent on a work item or
  open a new session. Pinrail counts the sessions of the last 30 days.
- Show the lines in a session's thread in one compact style, with an icon
  and the time on each. A session that Pinrail started shows its start and
  its first run in one line.
- Open a review from a work item's side panel in that panel. Closing the
  review shows the work item again.
- Start the quick add on the open work item's repository, as it already
  does for the open session or review.
- Show a sidebar session's full title in its tooltip, with its state,
  what it is doing or waits for, its agent and branch, and what waits on
  you.
- Mark questions that were withdrawn, declined or expired with a badge
  in a session's thread, and show the reason in full colour.
- Hide a session's details at first in a narrow window, so the terminal
  keeps its width. The details button, or ⌘⇧B, shows them over the
  thread, and Esc hides them again.
- Show an ended run in a session's Terminal view as one message, with
  how and when it ended and a **Resume** button, above its last screen
  while Pinrail keeps it.
- Make the divider of a session's split view easier to find. Its handle
  is larger, and a line across it shows on hover and while you drag it.
- Keep an agent's text readable in a light theme. Colours that nearly
  vanish on the background, such as a white bullet, are darkened just
  enough to read.
- Show the state of a session's terminal with a coloured dot in the bar
  below it: viewing, typing, reconnecting or disconnected.
- In a narrow window, a session's header hides the start time and shows
  Stop and Resume as icons, so the title keeps its room.
- Rearrange the quick add for narrow widths. **Add** and a new **Add more**
  button sit beside **Cancel** on the title line. The repository, the
  parent and **Add and start** share the row under the description, and
  the key hints stay on one line.
- Archiving a session stops its agent when Pinrail runs it.
- Show the status badge in a session's header as a compact pill that fits
  its text. In a narrow header, the badge shortens its detail and keeps
  the state's name.
- System notifications follow the inbox: a kind of notification turned off
  in the inbox, a muted project or repository, or a muted work item or
  session is never announced.
- When an agent Pinrail runs goes on in a new session, as after
  `/clear`, its open session page follows the terminal there, and the
  session it left links to the new one, also from its **Terminal** view.
- Starting an agent from Pinrail opens its session at once, also for
  Codex and Antigravity CLI, which report their own session id later.
  The session's details show that id as **Agent session**, and **Copy
  session id** copies it.
- Starting Codex or Antigravity CLI from Pinrail needs the agent
  connected, since it tells Pinrail its session only through its hooks.
  The **New session** page says so and connects it with one click.
- A session that Pinrail runs takes its status from its terminal when its
  agent reports there, as Claude Code does. It shows Working, Needs you
  with the prompt's text, and Finished even when the agent is not
  connected.
- A session whose agent reports no state, through hooks or its terminal,
  no longer shows Working after a status or Stopped after its last stage.
  A status names the work, not whether the agent still works.
- Messages the agent has not received yet wait at the top of the message
  box, a line each, where you can delete them. A message joins the session's
  thread when the agent receives it, so it no longer sits above what the
  agent did after you sent it.
- A session's header has the same two rows for every session: the title
  and its state, then where the agent works, since when, and the work
  items it holds. Archive, Mark as unread and Copy session id are in the
  **⋯** menu beside the title, the same menu as the session's row in the
  sidebar. The counts of reviews and questions are in the session's
  details.
- The Pinrail skill tells agents to fence a diff that has a line of three
  backticks with four, so that the diff shows whole in a question. Update
  the Pinrail skill in Settings › Agents for the new advice.
- An agent can no longer claim a work item while an item it depends on
  is open. You can still claim it in the app.
- Ordered by status with sub-items shown, the work items list puts a
  parent first when any item under it is in progress.
- A session you open again shows its thread at once, where you left it,
  or at its newest message if you were there.
- When you come back to the inbox, Sessions, Work items or Projects, the
  page keeps its open side panel and its scroll position.
- The Work items page remembers which parents you folded or unfolded,
  across page changes and restarts.
- A new project starts with the colour fewest projects have, so projects
  look different while unused colours remain.
- A session's thread shows what the agent is doing on a line above the
  message box: that it is working, whenever its hooks report so, or that
  it waits for your permission.
- On the New session page, Enter in the first message starts the session,
  and Shift+Enter starts a new line.
- A plugin's files must have names every system can hold, on macOS and
  Linux too: installing or updating refuses a plugin with a file such as
  `view/aux.js`, `view/con.css` or `a:b.txt`, which Windows cannot keep.
  A plugin installed before keeps working as it is.
- In the markdown plugin, a long context above the document starts
  folded to its first lines. **Show more** opens it, and **Show less**
  folds it again.
- In the feedback plugin, Enter leaves a free-text answer, and Shift+Enter
  starts a new line.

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

## [0.6.0]

### Added

- Anonymous usage data and crash reports. Pinrail records which features
  are used and how often, never what you review, and sends a report when
  it crashes, with file paths and quoted text removed. Both start once you
  answer the notice in the inbox, and you can turn either off in Settings ›
  Privacy, or with `DO_NOT_TRACK`. Show what is sent shows exactly what
  leaves your computer. See the new Usage data and crash reports page in
  the docs.
- Work items. Record tasks in Pinrail, with sub-items and dependencies,
  on the new Work items page. Each repository numbers its items under a
  key prefix, such as `PIN-42`. Agents add, take and close them with
  `pinrail items`. The reviews and questions an agent sends belong to
  the item it holds, or to the items it names with `--item`; an agent
  that holds several names them, or says with `--no-item` that it asks
  about none. A review can belong to several items, which its header lets
  you change.
- Open a work item in a panel beside the list, with its sub-items,
  reviews, comments and files. Drag an item onto another to make it a
  sub-item, or to another project or repository. Put items on hold, queue
  them for agents to take first, and attach files to them.
- Add a work item from any page with ⌘⇧C. Typing `#` in an item's text
  suggests other items to link.
- A session's work items open beside its thread, and the thread shows
  the changes the agent made to them and its comments on them.
- Open the Work items page from the menu bar icon's menu.
- `pinrail items show` saves the item's files to a temporary folder and
  prints the path of each.

- Projects. Group repositories into a project on the new Projects page,
  by dragging them under it. A project has a name, an optional
  description, and an avatar with a colour and an emoji or up to three
  letters. Agents need no change: a review or a session names its
  repository, and shows under the project that repository is in.
- Group the inbox, the sidebar's sessions and the Sessions page by
  project. A repository in no project is a group of its own. The Sessions
  page can also group its sessions by repository.
- Filter the inbox, the history, the Sessions page and the sidebar's
  sessions by a project or a repository, from a menu that you can type
  in.
- Go to the projects, create one, or show a project's reviews from the
  command palette.
- Delete a review, with every round of it, from the **…** menu of its row
  in the history, from its header or from the command palette. A round
  that still waits is discarded first, so the agent stops.
- Delete a repository from the Projects page. Its reviews, questions and
  sessions are deleted, and what still waits is discarded first, so the
  agents waiting on it stop.
- Press `/` to search the Projects page and the official plugins in
  Settings, as in the inbox and the Sessions page.
- Collapse all on the Projects page folds every group.
- The sidebar shows a Clear filters button while a filter hides
  sessions. Its Agent and Status filters show each agent's icon and each
  status's mark.
- A page keeps its filters when you leave it and come back.

- Find text in a session's thread with ⌘F, as in a review's view.
- `pinrail ask --suggest-reply` suggests the reply the agent expects. The
  empty comment box shows it, and Tab takes it.
- `pinrail ask --attach` sends a file with a question, such as a
  screenshot or a log. The question lists it, and its context can show an
  image in place.
- ⌘1 to ⌘4 go to the Inbox, Sessions, Work items and Projects pages.
- A fenced `diff` block in a question's context, a note or a work item
  shows as a diff view, one file at a time, with the old and new line
  numbers and the added and deleted lines marked. Buttons step through
  the files of a diff that has several, and a long file scrolls inside
  the view.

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

## [0.5.0]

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

## [0.4.1]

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

## [0.4.0]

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

## [0.3.0]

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

## [0.2.0]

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

## [0.1.3]

### Fixed

- A review's notification closes when you open the review in the window
  or it stops waiting. On Linux, notifications stayed in GNOME's list, and
  Ubuntu Dock kept counting them on the app's icon.
- On Linux, the menu bar icon is white, so it can be seen on GNOME's dark
  top bar.

## [0.1.2]

### Changed

- `pinrail plugins new --playwright` takes the plugin SDK from npm, as
  `pinrail-sdk`, rather than from the tarball on the SDK's GitHub release.

### Fixed

- On macOS 26, the button that shows and hides the sidebar no longer
  touches the window's close, minimize and zoom buttons.
- The button that shows and hides the sidebar stays at the top when the
  sidebar scrolls.

## [0.1.1]

### Changed

- A review's _Discard_, _Copy decision as markdown_ and _Maximize_ buttons
  are at the right of the review's header, beside its status, rather than
  in the window's top bar.

### Fixed

- In a window too narrow for the sidebar, the page now takes the whole
  width, and the window's buttons no longer cover the top bar on macOS.

## [0.1.0]

Initial version of Pinrail.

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
