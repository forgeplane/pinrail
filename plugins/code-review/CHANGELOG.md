# Changelog

This plugin is released with the Pinrail app, which carries it among its
official plugins. Each version names the release of the app that first
carries it.

## [1.3.3] - Pinrail 0.9.1

### Fixed

- The payload schema and the README tell the agent to run `git diff` with
  `--no-ext-diff --no-color`, so that an external diff tool or colors set
  in git do not end up in the review.

## [1.3.2] - Pinrail 0.7.0

### Fixed

- The decision that an agent reads shows a proposal without a file or
  line, such as a reply to a thread, without the location `None:None`.
- A review with no comments at all, neither proposed nor the reviewer's
  own, is handed over with **Approve**, and the decision that an agent
  reads starts with **Approved**. It used to show only the review's title
  and who decided it.
- **n** and **p** go to the proposals in the order the page shows them. A
  proposal on a line outside the diff, which is shown after its file's
  diff, is no longer visited before the others. When the focused
  proposal is off screen, as the first one can be when a review opens,
  **n** and **p** scroll to it first. A jump to a proposal far down a long
  review no longer stops short of it.

## [1.3.1] - Pinrail 0.6.0

### Fixed

- A diff given as `git diff` prints it, with its `diff --git`, `index`,
  `---` and `+++` lines, no longer shows those lines as code, and each
  file's counts of added and deleted lines are right.
- The change's link is shown only for an `http` or `https` address.
- A note or a line comment typed and not yet saved goes with the
  decision when you hand the review over. A rejection's reason typed in
  its note box was left out.

## [1.3.0] - Pinrail 0.4.1

### Changed

- A saved note and a comment of your own have edit and delete buttons at
  the right of their header, shown while the pointer is over them or the
  focus is in them. They replace the note's delete cross.
- The fields for a proposal's note and for a comment of your own look
  like the change map's: one box with the text, the microphone and an
  add button at its end. Once the text wraps, the buttons move to a row
  under it, with the keys that add the text and start a new line.

## [1.2.0] - Pinrail 0.3.0

### Added

- A proposal's note and a comment of your own can be dictated in the
  macOS app, from a microphone beside the note's Save and the comment's
  Cancel buttons.
- Arrows in the toolbar move to the previous and next undecided
  proposal, as P and N do, between a count of where the focus is among
  the proposals.

### Changed

- Esc closes what the view has open, such as a comment, a note or a
  confirmation, and otherwise goes to the app, which closes the inbox's
  panel with it. It is no longer one of the view's declared shortcuts.
- The next and previous undecided proposal are N and P, and every
  proposal is Shift+N and Shift+P. J and K now move through the inbox.
- The view fits a narrow frame, such as the inbox's side panel. Below
  860 pixels the file tree opens as a drawer over the diff. Below 640
  pixels the title keeps a line of its own, the toolbar's buttons show
  only their icons, and the agent's summary puts its buttons under its
  text. A card narrower than 480 pixels puts its buttons under its title.

## [1.1.0] - Pinrail 0.2.0

### Added

- Syntax highlighting of the diff, of suggested changes and of code blocks
  that name their language, in the language of each file. A file of more
  than 5,000 diff lines, and every file in an app older than this
  release, is shown without it.

## [1.0.0] - Pinrail 0.1.0

The first version. It shows a change's diff with the comments a
reviewing agent proposes to post, each accepted or rejected with an
optional note, reply threads, suggested changes and the reviewer's own
line comments.
