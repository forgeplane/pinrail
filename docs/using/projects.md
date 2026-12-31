---
title: Projects
description: "Group repositories into projects, so that the inbox and the sidebar show the work of several repositories together."
---

A project is a set of repositories that you group under one name, such as an app, its infrastructure and its plugins. Grouped by project, the inbox and the sidebar show the reviews and the sessions of all its repositories together. A repository belongs to at most one project.

Projects can in turn be grouped into [workspaces](/docs/using/workspaces/), such as Work and Personal, which Settings › Projects shows as tabs.

Agents know nothing of projects. A review or a session names its repository, and Pinrail shows it under the project that repository is in. Adding a repository to a project also moves its earlier reviews and sessions there.

![The Projects section of Settings: two projects with their repositories, and the repositories in no project below them.](screenshot:projects "Each project lists its repositories.")

## Managing projects

You manage projects in **Settings › Projects**. To open it, press <kbd>⌘4</kbd>, or choose **Manage projects…** at the end of the _Project or repository_ filter of the inbox, the Sessions page or the Work items page. The section lists the projects by name, each with its repositories under it and the number of repositories it has. Beside a repository's name are the number of its sessions, without the archived ones, and of its open work items. Click a number to close Settings and open the Sessions or Work items page filtered to that repository. A repository that has work items shows their key prefix at the end of its row. **In no project** lists every other repository that sent a review or a session.

- **Create a project** with **New project**. A form opens at the top of the list. Give the project a name and, if you like, a description, a colour and an icon: an emoji, or up to three letters. Without an icon, the project's avatar shows the first letter of its name. A new project starts with the colour that the fewest of your projects have. Press <kbd>Esc</kbd> or **Cancel** to close the form without creating the project.
- **Add a repository** by dragging it under a project. Drag it under **In no project** to take it out again. The **…** button at the end of a repository's row also moves it, or starts a new project with it.
- **Change a project** with **Edit…** in the **…** menu of its heading. The same form opens in place of the project's heading. **Delete project…** removes the project and nothing else: its repositories are in no project again, and their reviews and sessions stay as they are.
- **Change a repository's key prefix** with **Change key prefix…** in its **…** menu, and edit the prefix in the repository's row. The prefix begins the keys of the repository's [work items](/docs/using/work-items/), such as `PIN-42`, and is two to five capital letters. The old keys still find the items.
- **Merge a repository into another** with **Merge into repository…** in its **…** menu. Choose the other repository, and the dialog shows what moves: the work items, reviews and sessions. If the other repository has no work items yet, the keys stay the same. Otherwise the items take new keys, and the old ones still find them. The other repository stays in its workspace. A merge cannot be undone.
- **See which repositories were merged into another** under its name, as **Also known as**. An agent that still uses an old name works in the other repository. To change that, choose **Stop using the name** in the repository's **…** menu. What was merged stays, and new work under the old name goes to a repository of its own again.
- **Delete a repository** with **Delete repository…** in its **…** menu. This deletes all of its work items, reviews, questions and sessions, including those in the history, and cannot be undone. Reviews and questions that still wait are discarded first, so the agents waiting on them are told to stop. A repository appears again if an agent later sends a review or a session from it.
- **Fold a project** with the arrow before its name, or every group with **Collapse all**, beside the filter, which becomes **Expand all**. **Filter** the list by a project's or a repository's name.

## When a repository gets another name

Pinrail names a repository after its Git remote, such as `acme/api`. A checkout without a remote has the name of its folder, and its worktrees are listed under the same name. When you add a remote or change it, the repository gets another name, and its sessions move to it within a minute. This includes the sessions whose agents have stopped. The sessions on [remote hosts](/docs/using/remote-hosts/) move when their agent next reports a status.

Work items and reviews stay under the old name until you move them, because two folders without a remote can have the same name. A card at the bottom of the sidebar shows how many are left. Click **Move…** to see what moves and what happens to the keys, then **Move** to confirm. **Keep separate** closes the card and leaves everything where it is.

## Grouping by project

- **Inbox:** **Display options**, at the right of the header, groups the waiting reviews by project, by repository, or shows them in one list. Grouped by project, a repository in no project is a group of its own, and in a project with several repositories each review names its repository.
- **Sidebar:** the button at the right of the sessions heading opens its menu. Under **Grouping**, choose **Project**.
- **Sessions page:** **Display options** groups the sessions by project, by repository, or shows them in one list.
- **Filters:** _Project or repository_, in the **Filter** menu of the inbox, the history and the Sessions page, lists the projects first. Choosing a project shows the reviews or sessions of all its repositories. Type in it to find a project or a repository by name. In the sidebar, the **Project or repository** filter of the sessions heading's menu works the same way, and you can choose several projects and repositories there.

The command palette, <kbd>⌘K</kbd>, has **Manage projects**, **New project…**, and **Show** followed by a project's name, which opens the inbox filtered to that project.
