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
  /** A ticket that opens one attach to `terminal`. */
  ticket(terminal: string): Promise<string>;
  /** The WebSocket address of a terminal's attach, without its query. */
  attachUrl(terminal: string): Promise<string>;
  /** Opens a link that the person clicked in a terminal. */
  openLink(uri: string): void;
};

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
