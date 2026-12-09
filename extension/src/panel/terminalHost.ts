// The side panel's terminal host: tickets and the attach address come from
// the app through the shared client, a link clicked in a terminal opens in a
// new tab. The terminals draw in the page's theme, which theme.ts sets.

import { runtime } from "@pinrail/client";
import { setTerminalHost, type TerminalSettings } from "@pinrail/terminal/host";

/** The terminal settings of the side panel, where the app's are not known. */
export const PANEL_TERMINAL: TerminalSettings = {
  renderer: ["ghostty"],
  optionAsMeta: "off",
  screenReader: false,
  clipboardWrite: true,
};

let registered = false;

/** Registers the host once. */
export function registerTerminalHost() {
  if (registered) return;
  registered = true;
  setTerminalHost({
    // libghostty-vt alone: the extension bundles no other renderer
    renderers: { ghostty: () => import("@pinrail/terminal/renderers/ghostty/view").then((m) => m.ghosttyRenderer) },
    ticket: runtime.ticket,
    attachUrl: runtime.attachUrl,
    openLink: (uri) => {
      if (/^https?:/i.test(uri)) void chrome.tabs.create({ url: uri });
    },
  });
}
