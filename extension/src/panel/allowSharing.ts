// The access that sharing a tab needs, asked for while the person's click
// still counts.

import { hasDebugger } from "../shared/debugger";

/** The match pattern of a site's pages, on any port, which the light capture needs to read. */
export const sitePattern = (origin: string) => {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
};

/** Asks for access to the pages of `origin`, and answers whether the extension has it. */
export async function allowSite(origin: string): Promise<boolean> {
  const origins = [sitePattern(origin)];
  // the Firefox build has every site from its install, and Firefox refuses to be asked for one again
  if (!hasDebugger()) return chrome.permissions.contains({ origins });
  return chrome.permissions.request({ origins }).catch(() => false);
}

/** Asks for access to `origin` and checks the debugger. Answers why
 *  sharing cannot go ahead, or null when it can. Call it first in a
 *  click handler, before any other await. */
export async function allowSharing(origin: string): Promise<string | null> {
  // the page's console and requests are read through the site's access
  if (!(await allowSite(origin)))
    return `Pinrail needs access to ${origin.replace(/^https?:\/\//, "")} to read the tab.`;
  if (!hasDebugger()) return null;
  // the debugger is granted at install: Chrome does not let an extension ask for it later
  const allowed = await chrome.permissions.contains({ permissions: ["debugger"] });
  if (!allowed)
    return "Chrome has not given Pinrail its debugger, which reads a shared tab. Reload the extension in chrome://extensions.";
  return null;
}
