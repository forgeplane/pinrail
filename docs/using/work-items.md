---
title: Work items
description: "Record the tasks you and your agents work on, with sub-items and dependencies, and let agents take the next one that is ready."
---

A work item is a task recorded in Pinrail, such as a feature, a bug or a step of a plan. You add work items in the app, and agents add, take and close them with `pinrail items`. Each item belongs to a repository, and can have sub-items and depend on other items. Pinrail works out which items are ready, so that an agent can take the next one without asking you. [Work items](/docs/concepts/work-items/), under Concepts, explains how items, sessions and reviews connect.

## Keys

Each repository numbers its work items under a prefix of a few capital letters taken from its name, such as `PIN` for `pinrail`. An item's key is the prefix and the number, such as `PIN-42`. Inside the repository's git checkout, an agent can also name an item by its number alone.

To change a repository's prefix, choose **Change key prefix…** in the **…** menu of its row in [Settings › Projects](/docs/using/projects/). The items take the new prefix, and their old keys still find them, so links and commit messages that name an old key keep working.

A key in a description, a comment, a note or a message, such as `PIN-42`, links to its item, wherever Pinrail shows the text.

## Status

An item is in one of four states:

- **Open:** nobody is working on it yet.
- **In progress:** a session, or you, has claimed it.
- **Done:** its work is finished.
- **Cancelled:** it will not be done. Cancelling an item also cancels its sub-items that are still open or in progress. Pinrail asks first when an item has any.

An open item is **ready** when every item it depends on is done and it has no open sub-item. An item waiting for another is **blocked**. An agent cannot claim a blocked item, and you still can. A parent item waits for its sub-items in the same way. A parent's row shows how many of its sub-items are closed, with a ring that fills as they close, and how many are in progress. To count every item under a parent, at any depth, turn on **Count sub-items at every level** in Settings › Work items. An item's panel shows both counts when they differ. When its last open sub-item is done or cancelled, and at least one of them is done, the parent is done too, unless someone works on it or something of it waits for you. Turn this off in Settings › Work items to close parents yourself. Pinrail refuses a dependency or a parent that would make items wait for each other in a circle.

## The Work items page

Open **Work items** in the sidebar. The count beside it is the number of items that are open or in progress.

![The Work items page: a plan nested under its item, with one step done, one in progress and two waiting for it, and the step in progress open in the panel beside the list.](screenshot:work-items "Work items, with one open in the panel.")

- **Add an item** with the field at the top of the page, or press <kbd>C</kbd>. Type its title, and choose its repository and, if you like, its parent. Press <kbd>Enter</kbd> to add it. From any other page, use the [quick add dialog](#add-an-item-from-any-page).
- **Filter** the list with the **Filter** menu at the right of the header: by status, by a project or a repository, and by who created the item. _Open_ shows the items that are open or in progress, and _Closed sub-items_ adds the done and cancelled sub-items of the parents listed, after their open ones. **Waiting on you** shows the items with a review or a question that waits for you. Each filter that is on shows as a chip under the header: click its × to remove it, or **Clear filters** to remove them all. The page keeps its filters when you go to another page and come back.
- **Search** with the search field, or press <kbd>/</kbd> to go to it. Pinrail searches the titles, descriptions and comments of the work items and lists the best matches first. When the match is in a description or a comment, the row shows the matching text under the title. The button at the left of the field, or <kbd>⌥T</kbd>, switches to searching the titles only. To find one item, type its number or key, such as `42`, `#42` or `PIN-42`. Press <kbd>Esc</kbd> to leave the field and use the keys on the results.
- **Display** the list as **Display options** says. _Grouping_ groups the items by project or by repository, or shows them as one list. _Ordering_ lists them oldest or newest first, recently updated first, by status, or by title, and orders sub-items under their parent the same way. _Sub-items_ shows them nested under their parent, or each as a row of its own. With sub-items nested, **Fold all** beside the search field folds every parent, and **Unfold all** opens them again. The page remembers which parents you folded. A done or cancelled item starts with its sub-items folded, unless you turn off **Fold done parents** in Settings › Work items. **Show next item** marks each repository's next item with **Next**. See [How agents use work items](#how-agents-use-work-items).
- **Make an item a sub-item** by dragging it onto another item. An item dropped on an item of another repository stays in its own repository and keeps its key.
- **Move an item to another repository** by dragging it onto another group's heading, which is outlined while you drag. Grouped by project, a project with several repositories asks which one. The item takes the next number there, and its old key still finds it.
- **Move** through the list with <kbd>J</kbd> and <kbd>K</kbd>, and open the selected item with <kbd>Enter</kbd>. The page lists 100 top-level items at a time, each with its sub-items: the buttons at the bottom go to the next and previous pages.

![The Work items list with a search for the word requests. Both rows matched in their descriptions, and each shows the matching text under its title, with the word marked.](screenshot:work-items-search "A search lists the best matches first, with the text that matched.")

On the selected item, <kbd>S</kbd> claims it for you or releases it, <kbd>D</kbd> marks it done or opens it again, <kbd>X</kbd> cancels it or opens it again, and <kbd>H</kbd> puts it on hold or takes it off hold, and <kbd>⌘⌫</kbd> deletes it, after asking.

Put an item on hold to keep it without starting it. No agent takes it, nor any of its sub-items: `pinrail items next` passes over them, and an agent that tries to claim one is told to ask you. An item on hold still blocks the items that depend on it. It is listed with the open items, dimmed; choose _On hold_ in the status filter to list only the items on hold. Putting an item on hold releases it and each of its sub-items that is in progress, and each agent working on one is told to stop the next time it runs `pinrail status`. When there is such work, Pinrail lists it and asks you first. Only you put an item on hold or take it off.

Queue the items you want done first, in the order you want them. Press <kbd>Q</kbd> on an item, or click _Queue_ in its panel, to add it to the end of the queue, and press <kbd>Q</kbd> again to take it out. Each queued item shows the queue icon and its place in its row: press <kbd>⇧↑</kbd> and <kbd>⇧↓</kbd> on a queued item to move it up or down the queue. `pinrail items next` offers the first ready item of the queue in the agent's repository before any other, after the sub-items of what the agent already holds. An item stays queued while an agent works on it, and leaves the queue when it is done, cancelled or put on hold. There is one queue across all your repositories, and only you change it.

## Add an item from any page

When something comes up while you read a review or follow a session, add it as a work item without leaving the page. Press <kbd>⌘⇧C</kbd>, or choose _Add a work item_ in the command palette, <kbd>⌘K</kbd>.

![The quick add dialog over a session's thread: a title, the repository of the session, no parent yet, and a description that names another item by its key.](screenshot:quick-add "Adding a work item while you follow a session.")

- **Title:** what needs to be done, in one line.
- **Repository:** the repository of the session, the review or the work item you are looking at, else the one the page is filtered to, else the one you used last. Choose another from the list.
- **Parent:** the item it is part of, if any.
- **Description:** optional, in Markdown. Paste or drop files to attach them, and type `#` to link another item.

Press <kbd>Enter</kbd> in the title, or click the arrow, to add the item and close the dialog. **Add more**, beside the arrow, or <kbd>⌘Enter</kbd>, adds it and keeps the dialog open for the next one. <kbd>Tab</kbd> moves between the title and the description, and <kbd>⇧Tab</kbd> in the title switches to the next repository. In the description, <kbd>Enter</kbd> starts a new line: <kbd>⌘Enter</kbd> adds the item, and <kbd>⌘⇧Enter</kbd> adds it and keeps the dialog open. A message names the item once it is added, and <kbd>Esc</kbd> closes the dialog without adding anything.

To add the item and start an agent on it at once, click **Add and start** at the bottom right, or press <kbd>⌥Enter</kbd> in the title or <kbd>⌘⌥Enter</kbd> in the description. Pinrail starts the agent you used most in the last 30 days, in the folder of the item's repository that you used last, with the item's title, description and files as its task, and the new session claims the item. The arrow beside the button changes the agent and the folder, and the host once you have added a [remote host](/docs/using/remote-hosts/). When Pinrail knows no folder of the repository, it asks for one first. The field at the top of the Work items page has the button too.

## An item's panel

An item opens in a panel beside the list. The panel shows:

- the item's title and description, which you can edit in place, or with <kbd>T</kbd> and <kbd>E</kbd>;
- its status, its repository, its parent and its link, which you change from their controls;
- a graph of what the item depends on and what it blocks, and its sub-items;
- its reviews and questions, and the sessions that worked on it. A review that you click opens in the panel, and closing the review shows the item again;
- its comments and activity: every change, with who made it and when.

To attach an image or a file to the description or to a comment, paste it, drop it on the field, or use the paperclip. Pinrail uploads it and links it where the cursor is, and shows an image in place. The files of the description are listed under it: point at one and click its × to remove it, with its link.

To link another work item in a description or a comment, type `#` and part of its key or title, then choose it from the list with the arrow keys and <kbd>Enter</kbd> or <kbd>Tab</kbd>. The query can hold several words separated by single spaces, each matched on its own, and a number goes on from the key into the title, as in `#133ign`. The list shows the closest matches first, the items still to do before the done and cancelled ones. Pinrail puts the item's key in its place, which links to the item.

Add a comment in the field at the end of the panel, and post it with ⌘Enter or the arrow. Enter starts a new line, and in the macOS app you can dictate the comment with the microphone. When a session holds the item, your comment reaches the agent the next time it runs `pinrail status`, like a message.

To start an agent on the item, click **Start** with the agent's name, beside the item's status. Pinrail starts the agent you used most in the last 30 days, in the folder of the item's repository that you used last, and the arrow beside the button changes the agent and the folder. The agent's first prompt holds the item's title, description and comments, and names each attached file with the command that saves it. The new session claims the item. The button shows until the item is done or cancelled.

Once you have added a [remote host](/docs/using/remote-hosts/), the menu of the arrow also lists the hosts. Choose one to see the agents installed there and the folders of the item's repository on it. The button then names the host. If Pinrail knows no folder of the repository on that host, it asks for one: type a path, such as `~/code/app`, which Pinrail completes from the folders on the host. A host that is not connected cannot be chosen, nor can an agent that must first be [connected on the host](/docs/using/remote-hosts/#agents-on-a-remote-host). The next item starts on this computer again, unless you choose the host for it too.

The button beside **Parent** opens the parent item. The bell in the panel's header mutes the item's notifications, and unmutes them.

The other buttons in the panel's header copy the item as Markdown, open its link, and delete it. Deleting an item also deletes its sub-items, and cannot be undone. Its reviews stay in Pinrail.

## Work items elsewhere in the app

- **Reviews:** a review that belongs to work items shows each item's key and title in its inbox row and in its header. In the header, the × on an item takes the review, with all its rounds, out of it, and **Add to a work item…** adds it to another.
- **Sessions:** a session's header names the item it is working on, and its details list every item it worked on. Its thread shows the comments its agent wrote on work items, each with the item's key and title, among its statuses and reviews, and a short line each time the agent added an item, started or stopped working on one, or changed its status. Typing `#` in the message box under a session's thread lists the work items, as it does in a description.
- **Command palette:** <kbd>⌘K</kbd> finds a work item by its key or its title.

## How agents use work items

An agent with the `pinrail` skill knows the commands. When you ask it to work through the items, it takes the next ready item of its repository, reads it, does the work, and marks it done with a comment that says what changed and where.

```sh
pinrail items next --claim
pinrail items show PIN-42
pinrail items done PIN-42 --comment "Loader in core/src/themes.rs, commit 3f2a1c."
```

`pinrail items show` saves the files of the item and of its comments in a temporary folder, and prints the path of each, so that the agent can read a screenshot or a log you attached.

`pinrail items next` chooses among the ready items of the current repository. A sub-item of an item the session already holds comes first, then the first ready item of your queue. After that, the item that unblocks the most other items comes first, then the oldest. There is no priority field: to choose what comes next, queue it. To see it on the Work items page, turn on **Show next item** in **Display options**. The item that `pinrail items next` gives an agent that holds nothing then shows **Next** in its row, one in each repository.

![The Work items list with Show next item on. One item in each repository carries a Next mark.](screenshot:work-items-next "The next item of each repository, marked Next.")

While a session holds one item, the reviews and questions it sends belong to it. When it holds several, the agent names the ones each is for with `--item`, or sends it for none with `--no-item`. A review can belong to several items, and every round of it belongs to the same ones. In the review's header, the × on an item's chip takes the review out of that item, and **Add to a work item…** adds it to another. An item can be marked done only when each of its sub-items is done or cancelled, by you or by an agent. An agent must also wait until no review or question of the item waits for you.

Before an agent adds an item, it looks for one that already covers the work with `pinrail items search`, which finds open and closed items by what they are about. `pinrail items add` also lists the three items most like the new one. See [Work items](/docs/agents/cli/#work-items) in the CLI guide.

An agent that plans a larger piece of work can record the plan as a breakdown: a JSON file of items with their parents and dependencies, which `pinrail items add --file` adds in one request. Pinrail adds all of the items or none of them.

The [CLI reference](/docs/reference/cli/) lists every `pinrail items` command and option.
