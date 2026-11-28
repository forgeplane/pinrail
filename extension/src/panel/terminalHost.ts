// The side panel's terminal host: tickets and the attach address come from
// the app through the shared client, a link clicked in a terminal opens in a
// new tab, and the page's colour scheme follows the browser's.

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

/** Registers the host once, and keeps `data-theme` on the root element in
 *  step with the browser's scheme, which the terminals draw in. */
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
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    document.documentElement.dataset.theme = dark.matches ? "dark" : "light";
    window.dispatchEvent(new Event("pinrail:appearance"));
  };
  apply();
  dark.addEventListener("change", apply);
}
