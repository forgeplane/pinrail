---
title: Reviews and questions
description: "Decide a review in its plugin's view, step through its rounds, find it again in the history, and answer an agent's questions."
---

An agent asks for your decision in two ways. A review shows its work in a view made for that kind of work, such as a diff or a set of images, and sends your decision back when you hand it over. A question asks for a short answer, such as a choice between options, and waits in the session's thread. Both wait in [the inbox](/docs/using/inbox/) until you answer them. [Reviews](/docs/concepts/reviews/), under Concepts, explains what a review is and what the agent receives.

## Deciding a review

Open a review with <kbd>Enter</kbd> or a click. It opens in a panel beside the inbox, which stays in view. Depending on the plugin, the view shows a list, a diff, draft emails or a form.

- **Open as a page** with the button at the right of the panel's header, when the view needs more room. The page has a button that shows the review in the panel again.
- **Close the panel** with its *Close* button, or press <kbd>Esc</kbd>, from the view too. When the view has something of its own open, such as a comment, the first <kbd>Esc</kbd> closes that, and the next closes the panel.
- **Go to the next or previous review** with <kbd>J</kbd> and <kbd>K</kbd>, in the order the inbox lists them. They work while you work in the view too, unless you are typing in a field, and go round at the ends of the list: <kbd>J</kbd> on the last review goes to the first. <kbd>⌥↓</kbd> and <kbd>⌥↑</kbd> do the same.
- **Resize the panel** by dragging its left edge. Pinrail remembers the width.

The *History* tab opens a review in the same panel. To open reviews as a page of their own instead, set *Settings › General › Opening a review* to *As a page*.

1. **Decide in the view.** Use the controls that the plugin provides, for example to accept, reject, edit or comment. Your work is saved as a draft as you go, so you can open another review and come back to it.
2. **Add a note to the agent**, if you want to, in the box below the view. In the macOS app you can dictate it: click the microphone, speak, and click it again or press <kbd>Esc</kbd> to stop. The first time, macOS asks for access to the microphone and to speech recognition.
3. **Hand over** with the button, or <kbd>⌘↵</kbd>. The button says what will happen, such as *Hand over 3 of 5*. In the panel, Pinrail then opens the next review in the list, and closes the panel after the last one. On a review's page, Pinrail returns to the inbox.

:::caution[Drafts last only while Pinrail runs]
Quitting, restarting or updating Pinrail loses your drafts and any note to the agent that you have not handed over yet. Hand over a review before you quit the app.
:::

A review that includes attachments lists them above the view. Click *N files* to list each attachment with its name, size and type, and choose *Save…* to save one.

If the whole review is wrong, **discard** it with the *Discard* button at the right of the review's header, or press <kbd>⌘D</kbd> on the review or on its row in the inbox list. The agent is told to stop and is given your reason. From the review's header, Pinrail then returns to the inbox. See [Deciding and discarding](/docs/concepts/reviews/#deciding-and-discarding).

![The discard dialog, with a reason for the agent typed in.](screenshot:discard "When you discard a review, nothing is decided, and the agent is told to stop and is given your reason.")

:::tip[Focus on the view]
<kbd>⌘⇧M</kbd>, or the *Maximize* button at the right of the review's header, maximizes the plugin's view and hides everything else. Press <kbd>⌘⇧M</kbd> or <kbd>Esc</kbd> to restore it. The button beside it copies the decision as Markdown, the way the agent receives it.

<kbd>⌘F</kbd> finds text in the plugin's view, as find in page does in a browser. Type to highlight every match, press <kbd>Enter</kbd> or <kbd>⇧Enter</kbd> to go to the next or previous one, and press <kbd>Esc</kbd> to close the find bar. The search ignores case and covers the text the view shows, but not text inside form fields, in images or in parts the view has collapsed.
:::

## Rounds

When an agent revises a review you asked it to change, the new round opens with your previous verdicts beside each item. Step between the rounds of one review with <kbd>[</kbd> and <kbd>]</kbd>.

## History

Every review that has ended is on the inbox's **History** tab: decided, discarded, withdrawn or expired. Each row shows the outcome, who ended the review and when. Open one and it renders read-only, with the release of the plugin it was submitted to. Open the tab with <kbd>⌘⇧H</kbd>.

Each decided review shows what was decided, as its plugin counts it: for example *2 accepted · 1 rejected*, or a verdict such as *approved* in place of *decided*. The review's header shows the same, and so does the decision the agent receives.

![The History tab: ended reviews with their outcome and what was decided, their project, and when they ended.](screenshot:history "Reviews that were decided, discarded or withdrawn, newest first.")

To search the history, press <kbd>/</kbd> on the *History* tab and type one or more words. A review matches when each word appears in its title, plugin, requester, project, workflow or reference, or in the name of the person who decided it. As in the inbox, the content of a review is not searched. You can also filter by project, repository, plugin or outcome. The **Filter** menu has *Outcome* on the *History* tab only.

To choose how long history is kept, see *Keep reviews for* in [Settings](/docs/using/settings/#data).

### Deleting a review

To delete a review, choose **Delete review…** from the **…** menu at the end of its row on the *History* tab, or click the trash button in the review's header. The command palette has **Delete this review…** while a review is open. Every round of the review is deleted, with its decisions and comments, and this cannot be undone. If a round still waits, it is discarded first, so the agent waiting on it is told to stop.

## Stars

Star a review to find it again later. Click the star in the review's header, on its page or in the side panel, or press <kbd>⌘⇧S</kbd>. In the inbox, the star sits at the end of each row: it shows on a starred review, and on the others when the pointer is over the row. Click it again to remove the star. On the *History* tab, a starred round shows its star, and the **…** menu at the end of the row has **Star** and **Remove star**. Questions cannot be starred.

A star belongs to the round you starred. A review is shown as starred when any of its rounds is.

To list the starred reviews, turn on **Starred** in the inbox's **Filter** menu. On the **All** and **Waiting on you** tabs, it lists the waiting reviews with a starred round. On the *History* tab, it lists only the rounds you starred. A starred review is deleted with the rest of your history after the time set in *Keep reviews for*.

## Answering questions

![An agent session's thread: three questions waiting, the first answered with a note, and the box for a comment to the agent at the bottom.](screenshot:ask-thread "Questions waiting in a session's thread.")

Questions wait in the inbox like reviews, marked with a question icon and *asks you*. Open them and they show in their session's thread, in the panel beside the inbox or as a page. The questions an agent asks together are one message, numbered *1/3*, *2/3* and so on, and are sent back together.

- **Pick a choice** with a click, or press its number, <kbd>1</kbd> to <kbd>9</kbd>. A yes-or-no question takes <kbd>1</kbd> for yes and <kbd>2</kbd> for no. A star marks the answer the agent recommends. Click a picked choice again to unpick it.
- **Pick several** where the question says *Select all that apply*.
- **Answer in your own words** with *Other…*, which opens a field under the choices. A question without choices has its field open from the start.
- **Add a note** to an answer with the button at the right of the question, or press <kbd>C</kbd>. The agent receives the note with the answer.

In a field, <kbd>Enter</kbd> saves what you wrote and <kbd>⇧Enter</kbd> starts a new line. In the answer to a question without choices, <kbd>Enter</kbd> goes on to the next question. A saved note or answer shows under the question, with a pencil to edit it and a bin to delete it when you point at it. <kbd>Esc</kbd> leaves a field, so that the keys pick choices again.

The keys answer the current question, which shows its keys on its choices. A key that picks a choice moves on to the next question that has no answer yet. <kbd>N</kbd> and <kbd>P</kbd> go to the next and the previous question, and a click makes a question the current one.

### Sending the answers

The box at the bottom of the thread holds a comment to the agent on all the questions at once. You can dictate it with the microphone in the macOS app. When the agent suggests a reply, the empty box shows it: press <kbd>Tab</kbd> to take it, and edit it or send it as it is.

- **Send** with <kbd>Enter</kbd> in the box, the arrow button, or <kbd>⌘↵</kbd> from anywhere in the thread. A question you left alone goes back as not answered, and the arrow button's tooltip says how many there are. When the agent asked several sets of questions, Send also sends every other set whose questions you have all answered.
- **Decline** with the button in the box, or press <kbd>⌘D</kbd>, when the agent should not have asked. The agent is told to stop and is given your reason.

Once you have sent them, the answers show under their questions, with your notes and your comment. The thread stays open, so you can see what the agent does next.

## Keys

Keys for a review:

| Keys | Action |
|---|---|
| <kbd>⌘↵</kbd> | Hand over to the agent |
| <kbd>⌘⇧S</kbd> | Star or remove the star of the review |
| <kbd>⌘⇧M</kbd> | Maximize / restore the view |
| <kbd>⌘F</kbd> | Find in the view |
| <kbd>[</kbd> / <kbd>]</kbd> | Previous / next round |
| <kbd>J</kbd> / <kbd>K</kbd> | Next / previous review |
| <kbd>Esc</kbd> | Close the review panel |
| <kbd>⌘D</kbd> | Discard the review |

Keys for questions:

| Keys | Action |
|---|---|
| <kbd>1</kbd> to <kbd>9</kbd> | Pick a choice; <kbd>1</kbd> and <kbd>2</kbd> answer yes or no |
| <kbd>N</kbd> / <kbd>P</kbd> | Next / previous question |
| <kbd>C</kbd> | Add a note to the answer |
| <kbd>Enter</kbd> | Save a note or an answer; send, in the comment box |
| <kbd>⇧Enter</kbd> | A new line |
| <kbd>Esc</kbd> | Leave the field |
| <kbd>⌘↵</kbd> | Send the answers |
| <kbd>⌘D</kbd> | Decline the questions |

A plugin can add keys of its own. They are listed under the plugin in the <kbd>?</kbd> dialog while one of its reviews is open. On Linux and Windows, use <kbd>Ctrl</kbd> for <kbd>⌘</kbd> and <kbd>Alt</kbd> for <kbd>⌥</kbd>.
