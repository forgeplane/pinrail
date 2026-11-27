// A hosted terminal in the app's window: the app's settings, its tickets
// and attach address, and its links, around HostedTerminal.

import { runtime } from "../../api/runtime";
import { openAgentLink, revealFile } from "../../lib/native";
import { useSettings } from "../../state/settings";
import { HostedTerminal } from "./HostedTerminal";
import { setTerminalHost } from "./host";

export { terminalPool } from "./HostedTerminal";

setTerminalHost({
  ticket: runtime.ticket,
  attachUrl: runtime.attachUrl,
  openLink: (uri) => openTerminalLink(uri),
});

const HINTS = [{ keys: ["Ctrl", "`"], label: "Summary" }];

/** A hosted terminal; with `autoFocus`, it takes the keyboard once it is
 *  shown. */
export function TerminalPane({ terminal, autoFocus = false }: { terminal: string; autoFocus?: boolean }) {
  const { settings } = useSettings();
  const { renderer, option_as_meta, screen_reader, clipboard_write } = settings.runtime.terminal;
  return (
    <HostedTerminal
      terminal={terminal}
      autoFocus={autoFocus}
      hints={HINTS}
      settings={{
        renderer,
        optionAsMeta: option_as_meta,
        screenReader: screen_reader,
        clipboardWrite: clipboard_write,
      }}
    />
  );
}

/** Opens a link from the terminal: a web or mail link in the system's
 *  browser or mail client, as the agent's own links, which may lead to a
 *  server on this machine; a file shown in its folder rather than opened,
 *  since a program's output can name any file, an app among them. */
export function openTerminalLink(uri: string) {
  if (/^file:/i.test(uri)) {
    let path: string;
    try {
      path = decodeURIComponent(new URL(uri).pathname);
    } catch {
      return;
    }
    revealFile(path);
  } else openAgentLink(uri);
}
