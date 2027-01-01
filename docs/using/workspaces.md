---
title: Workspaces
description: "Split your projects and repositories into workspaces, such as Work and Personal, so that every view shows the work of one workspace at a time."
---

A workspace is a set of [projects](/docs/using/projects/) and repositories, such as those of your job or of your own projects. When you select a workspace, the inbox, the sidebar, the Sessions page, the history and the Work items page show only the work of its repositories, and their counts count only that work. Choose **All workspaces** to see everything again.

Each project and each repository belongs to exactly one workspace. A repository in a project is in the project's workspace. A [chat](/docs/using/sessions/#start-a-chat-without-a-folder) has no repository, so it shows in every workspace. Pinrail starts with one workspace, **Personal**, which holds every repository until you create another.

![The workspace switcher at the top of the sidebar, open on its menu of workspaces.](screenshot:workspaces "The switcher lists the workspaces and what waits in each.")

## Switching workspaces

The switcher at the top of the sidebar shows the selected workspace. Click it to open its menu, which lists the workspaces with the number of reviews and questions that wait in each, then **All workspaces** and **Manage workspaces…**.

- Press <kbd>⌃1</kbd> to <kbd>⌃9</kbd> to select the first nine workspaces, and <kbd>⌃0</kbd> to select **All workspaces**. On Linux and Windows, use <kbd>Alt</kbd> instead of <kbd>⌃</kbd>.
- In the command palette, <kbd>⌘K</kbd>, choose **Switch to** followed by a workspace's name, or **Switch to all workspaces**.

A dot on the switcher shows that reviews or questions wait in another workspace. Pinrail remembers the selected workspace when you quit.

Each workspace opens on the page that you last had open in it, such as a session or the Work items page with its filters. Pinrail forgets these pages when you quit. The first time that you select a workspace, you stay on the same list. If a session is open, Pinrail shows the Sessions page, and if a review is open, it shows the inbox. **All workspaces** keeps the page that is open.

When you open a review, a session or a work item of another workspace, for example from a system notification, a `pinrail://` link or the command palette, Pinrail switches to that workspace and says so. With **All workspaces** selected, nothing switches.

## Managing workspaces

You manage workspaces in **Settings › Projects**, which shows one tab for each workspace. To open it, choose **Manage workspaces…** in the switcher's menu. The section opens on the selected workspace.

![Settings, Projects, at the Work workspace. A tab for each workspace is above its projects and repositories, and the menu of the workspace is open, with Edit, Make default and Delete workspace.](screenshot:workspaces-manage "Each workspace has a tab with its projects and repositories.")

- **Create a workspace** with **New workspace**, at the right end of the tabs. Give it a name, a colour and, if you like, an icon.
- **Move a project or a repository** to another workspace by dragging it onto that workspace's tab, or with **Move to workspace** in its **…** menu. A project takes its repositories with it. The reviews, sessions and work items of a repository follow it to its new workspace.
- **Reorder the workspaces** by dragging their tabs. The order sets the switcher's menu and the number keys.
- **Change a workspace** with **Edit…** in the **…** menu of its tab. **Make default** makes it the workspace that new repositories go to.
- **Delete a workspace** with **Delete workspace…**. Choose the workspace that its projects and repositories move to. Their reviews, work items and sessions stay as they are. The last workspace cannot be deleted.

## New repositories

Pinrail adds a repository the first time a review, a session or a work item names it, and puts it in the default workspace. When you have several workspaces, a message says which workspace the repository went into, and its **Move…** button opens that workspace in Settings › Projects, where you can move the repository.

## Notifications

By default, every workspace raises system notifications whichever workspace is selected. To keep a workspace quiet while you work in another, turn off **Notify when another workspace is selected** on its tab in Settings › Projects. Its reviews and questions still reach the inbox, and it notifies you again as soon as you select it or **All workspaces**.

With a workspace selected, the menu bar icon and the Dock badge count what waits in that workspace and in the workspaces that still notify.

## What workspaces do not change

Plugins, themes, agents, settings and the history's retention apply to every workspace. Agents know nothing of workspaces: a review or a session names its repository, and Pinrail shows it in the workspace that repository is in.
