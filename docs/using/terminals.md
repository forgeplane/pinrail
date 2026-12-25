---
title: Terminals
description: "Open your own terminals in Pinrail, in the folder of a session, in another folder or on a remote host."
---

Pinrail has a panel for your own terminals, next to the agents that you run in it. Use it to run the tests of a change, start a development server or look at a folder without leaving the app. Each terminal runs your shell, such as zsh, or PowerShell on Windows.

![The terminal panel under a session's thread. It has two tabs, tail -f log/development.log and acme-api. The open one shows the output of git status and git diff.](screenshot:terminal-panel "The terminal panel under a session, with two terminals open.")

Press <kbd>⌘J</kbd> to show or hide the panel, or click the panel button at the right of the top bar. If no terminal is open, Pinrail opens one. The panel stays at the bottom of the window on every page, and each terminal has a tab. The tab shows the program that runs in the terminal, or the folder that the terminal is in while no program runs. A terminal on a remote host has the [icon of the host](/docs/using/remote-hosts/). Point at a tab to see the full path of the folder, and the host for a terminal on a remote host. When a workspace is selected, the panel shows the terminals of its repositories, and those that belong to no repository.

## Opening a terminal

Press <kbd>⌘T</kbd> or click **+** to open a terminal. It starts in the folder that the page is about:

- On a session or one of its reviews, the folder of the session. If the session runs on a remote host, the terminal opens on that host.
- On a work item, the folder you last used in the item's repository.
- On any other page, the folder that the open terminal is in, or your home folder.

To open a terminal somewhere else, click the arrow beside **+**.

![The menu beside the New terminal button. It lists the folder of this session, the recent folders, the home folder and Choose a folder.](screenshot:terminal-menu "The menu lists the folders in which a terminal can start.")

- **Recent folders** are the folders in which your agents worked.
- **Remote hosts** are the ones in [Settings › Hosts](/docs/using/remote-hosts/). The terminal opens in your home folder on the host. A host that is not connected is disabled.
- **Choose a folder…** opens the system's dialog.

**Open terminal here**, in a session's **⋯** menu, opens a terminal in the session's folder. The Terminal view of a session that has ended has the same button.

## Arranging the panel

- **Resize** the panel by dragging its top edge. Double-click the edge to restore the usual height.
- **Maximize** the panel over the page with the **⌃** button at its right, and click the button again to restore it.
- **Switch tabs** with <kbd>⌘⇧[</kbd> and <kbd>⌘⇧]</kbd>.

## Closing a terminal

Press <kbd>⌘W</kbd> while the keyboard is in the panel, or click the **×** on the tab. You can also close the terminals of a host on its page in [Settings › Hosts](/docs/using/remote-hosts/#the-page-of-a-host). If a program runs in the terminal, Pinrail names it and asks first. A terminal also closes when its shell exits, for example after `exit`. While the keyboard is outside the panel, <kbd>⌘W</kbd> closes the window.

Hiding the panel does not close its terminals, and the programs in them keep running.

## Quitting Pinrail

Terminals run in the [terminal host](/docs/concepts/terminal-host/), as agents do, so they can keep running after you quit Pinrail. Their tabs are there when you open it again. If a program runs in one of your terminals when you quit, Pinrail asks whether to leave it running. To make Pinrail stop asking, choose what it does under **Quitting with agents or terminals running** in [Settings › General](/docs/using/settings/#general). Terminals also keep running when Pinrail updates. They end when the computer restarts, and Pinrail does not open them again.

## Keys

| Action                 | macOS                            | Linux and Windows                                      |
| ---------------------- | -------------------------------- | ------------------------------------------------------ |
| Show or hide the panel | <kbd>⌘J</kbd>                    | <kbd>Ctrl+J</kbd>, or <kbd>Ctrl+⇧J</kbd> in a terminal |
| Open a terminal        | <kbd>⌘T</kbd>                    | <kbd>Ctrl+⇧N</kbd>                                     |
| Previous or next tab   | <kbd>⌘⇧[</kbd> or <kbd>⌘⇧]</kbd> | <kbd>Ctrl+⇧[</kbd> or <kbd>Ctrl+⇧]</kbd>               |
| Close the terminal     | <kbd>⌘W</kbd>                    | <kbd>Ctrl+⇧W</kbd>                                     |

The renderer and the other options in [Settings › Terminal](/docs/using/settings/#terminal) apply to these terminals too.
