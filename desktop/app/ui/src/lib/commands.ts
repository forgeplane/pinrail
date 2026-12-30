// The app's commands, defined once: what the command palette calls them, the
// keys that run them as the ? dialog shows them, which key presses are
// theirs, and whether the native menu sends them by id. The layout says what
// each one does; the palette, the key handler and the menu handler are all
// built from this table.

import { ALT, MOD, SHIFT, hasMod, isMac } from "./keys";

export type CommandId =
  | "search"
  | "go-session"
  | "go-inbox"
  | "go-sessions"
  | "go-items"
  | "go-projects"
  | "go-history"
  | "go-plugins"
  | "next-waiting"
  | "previous-waiting"
  | "add-item"
  | "start-agent"
  | "settings"
  | "toggle-theme"
  | "toggle-sidebar"
  | "toggle-terminals"
  | "new-terminal"
  | "previous-terminal"
  | "next-terminal"
  | "close-terminal"
  | "back"
  | "forward"
  | "shortcuts"
  | "whats-new"
  | "feedback";

export type Command = {
  id: CommandId;
  /** what the command palette calls it; none keeps it out of the palette */
  label?: string;
  /** the keys that run it, as the ? dialog and the palette show them */
  keys?: string[][];
  /** whether a key press is this command's */
  matches?: (event: KeyboardEvent) => boolean;
  /** the native menu sends it, as a command with its id */
  menu?: boolean;
};

/** ⌘ (Ctrl elsewhere) with `key`, and ⇧ when `shift`, with no other modifier. */
const withMod =
  (key: string, shift = false) =>
  (event: KeyboardEvent) =>
    hasMod(event) && !event.altKey && event.shiftKey === shift && event.key.toLowerCase() === key;

/** ⌘⇧ (Ctrl+Shift elsewhere) with the key at `code`, whose character Shift
 *  changes. */
const withModShift = (code: string) => (event: KeyboardEvent) =>
  hasMod(event) && !event.altKey && event.shiftKey && event.code === code;

/** ⌥ with an arrow, and no other modifier. */
const withAlt = (key: string) => (event: KeyboardEvent) =>
  event.altKey && !hasMod(event) && !event.shiftKey && event.key === key;

export const COMMANDS: Command[] = [
  {
    id: "search",
    // on Linux, Ctrl+Shift+K too, which a terminal lets through
    keys: isMac
      ? [[MOD, "K"]]
      : [
          [MOD, "K"],
          [MOD, SHIFT, "K"],
        ],
    matches: (e) => withMod("k")(e) || (!isMac && withMod("k", true)(e)),
    menu: true,
  },
  {
    id: "go-session",
    label: "Go to a session",
    // on Linux, Ctrl+Shift+O too, since a terminal keeps Ctrl+P
    keys: isMac
      ? [[MOD, "P"]]
      : [
          [MOD, "P"],
          [MOD, SHIFT, "O"],
        ],
    matches: (e) => withMod("p")(e) || (!isMac && withMod("o", true)(e)),
    menu: true,
  },
  {
    id: "go-inbox",
    label: "Go to inbox",
    keys: [
      [MOD, "1"],
      [MOD, "I"],
    ],
    matches: (e) => withMod("1")(e) || withMod("i")(e),
    menu: true,
  },
  { id: "go-items", label: "Go to work items", keys: [[MOD, "2"]], matches: withMod("2"), menu: true },
  { id: "go-sessions", label: "Go to sessions", keys: [[MOD, "3"]], matches: withMod("3"), menu: true },
  { id: "go-projects", label: "Manage projects", keys: [[MOD, "4"]], matches: withMod("4"), menu: true },
  { id: "go-history", label: "Go to history", keys: [[MOD, SHIFT, "H"]], matches: withMod("h", true), menu: true },
  { id: "go-plugins", label: "Plugins", keys: [[MOD, SHIFT, "P"]], matches: withMod("p", true), menu: true },
  { id: "next-waiting", keys: [[ALT, "↓"]], matches: withAlt("ArrowDown") },
  { id: "previous-waiting", keys: [[ALT, "↑"]], matches: withAlt("ArrowUp") },
  {
    id: "add-item",
    label: "Add a work item",
    keys: [[MOD, SHIFT, "C"]],
    matches: withMod("c", true),
    menu: true,
  },
  { id: "start-agent", label: "New session", keys: [[MOD, "N"]], matches: withMod("n"), menu: true },
  { id: "settings", label: "Open settings", keys: [[MOD, ","]], matches: withMod(","), menu: true },
  { id: "toggle-theme", label: "Switch theme", keys: [[MOD, SHIFT, "L"]], matches: withMod("l", true), menu: true },
  { id: "toggle-sidebar", label: "Show or hide the sidebar", keys: [[MOD, "B"]], matches: withMod("b"), menu: true },
  {
    id: "toggle-terminals",
    label: "Show or hide the terminals",
    // on Linux, Ctrl+Shift+J too, since a terminal keeps Ctrl+J
    keys: isMac
      ? [[MOD, "J"]]
      : [
          [MOD, "J"],
          [MOD, SHIFT, "J"],
        ],
    matches: (e) => withMod("j")(e) || (!isMac && withMod("j", true)(e)),
    menu: true,
  },
  {
    id: "new-terminal",
    label: "New terminal",
    keys: isMac ? [[MOD, "T"]] : [[MOD, SHIFT, "N"]],
    matches: isMac ? withMod("t") : withMod("n", true),
    menu: true,
  },
  { id: "previous-terminal", keys: [[MOD, SHIFT, "["]], matches: withModShift("BracketLeft") },
  { id: "next-terminal", keys: [[MOD, SHIFT, "]"]], matches: withModShift("BracketRight") },
  {
    // closes the window when the keyboard is not in the terminals, which on
    // macOS the menu's item asks for
    id: "close-terminal",
    keys: isMac ? [[MOD, "W"]] : [[MOD, SHIFT, "W"]],
    matches: isMac ? withMod("w") : withMod("w", true),
    menu: true,
  },
  { id: "back", keys: [[MOD, "["]], matches: withMod("["), menu: true },
  { id: "forward", keys: [[MOD, "]"]], matches: withMod("]"), menu: true },
  { id: "shortcuts", label: "Keyboard shortcuts", keys: [["?"]] },
  { id: "whats-new", label: "What's new in Pinrail", menu: true },
  { id: "feedback", label: "Send feedback…", menu: true },
];

/** A command by its id. */
export const command = (id: CommandId): Command => COMMANDS.find((c) => c.id === id)!;

/** The shortcuts a plugin's view sends to the app while it has the keyboard,
 *  each pressed with Ctrl: "n", "shift+c", or a key's code where Shift changes
 *  its character. On macOS the native menu receives them. Closing a terminal
 *  needs the keyboard in the terminals, so it is not among them. */
export const VIEW_KEYS: string[] = isMac
  ? []
  : [
      ...COMMANDS.filter((c) => c.id !== "close-terminal")
        .flatMap((c) => c.keys ?? [])
        .filter((keys) => keys[0] === MOD)
        .map((keys) => {
          const key = keys[keys.length - 1].toLowerCase();
          if (!keys.includes(SHIFT)) return key;
          return `shift+${{ "[": "BracketLeft", "]": "BracketRight" }[key] ?? key}`;
        }),
      // maximizes the view, which the review's screen handles
      "shift+m",
    ];
