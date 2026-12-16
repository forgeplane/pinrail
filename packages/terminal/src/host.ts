// What a hosted terminal needs from the page that shows it: tickets and the
// attach address, which the page's server gives, and what a link clicked in
// the terminal opens. The app's window registers its own, and so can
// another page that shows Pinrail's terminals, such as the browser
// extension's side panel.

/** The person's terminal settings that a view is made with. */
export type TerminalSettings = {
  /** The renderers to try, in order, or `auto`. */
  renderer: readonly string[];
  optionAsMeta: "off" | "left" | "right" | "both";
  screenReader: boolean;
  clipboardWrite: boolean;
};

export type TerminalHost = {
  /** The renderers the page may use, by id: RENDERERS for every renderer
   *  the package has, or fewer, which keeps the others out of the page's
   *  bundle. */
  renderers: Registry;
  /** A ticket that opens one attach to `terminal`. */
  ticket(terminal: string): Promise<string>;
  /** The WebSocket address of a terminal's attach, without its query. */
  attachUrl(terminal: string): Promise<string>;
  /** Opens a link that the person clicked in `terminal`. */
  openLink(uri: string, terminal: string): void;
  /** The paths of the files copied to the clipboard and of the files of
   *  the last drag, for a page that can read them, as the app's window
   *  can. Without them, a paste or a drop gives what the browser gives. */
  files?: { copied(): Promise<string[]>; dragged(dropped?: FileList): Promise<string[]> };
  /** Copies text to the clipboard, for a page whose web clipboard needs a
   *  click or a key press, as the app's window does. Without it, terminals
   *  copy through the browser's clipboard. */
  copyText?(text: string): Promise<void>;
};

import type { Registry } from "./view";

let current: TerminalHost | undefined;

/** Registers the page's host, before its first terminal is shown. */
export function setTerminalHost(host: TerminalHost) {
  current = host;
}

/** The page's host. */
export function terminalHost(): TerminalHost {
  if (!current) throw new Error("No terminal host is registered.");
  return current;
}

/** The page's host, if it registered one. */
export function registeredHost(): TerminalHost | undefined {
  return current;
}

/** Copies text to the clipboard through the page's host, or through the
 *  browser's clipboard when the host has no way of its own. */
export function copyText(text: string): void {
  const copy = current?.copyText ?? ((t: string) => navigator.clipboard.writeText(t));
  copy(text).catch((error: unknown) => console.warn("Could not copy to the clipboard:", error));
}
