// Which framework a page is a development build of, as the source lookup
// detects it. The side panel shows it beside the site, and the worker sends
// it with each shared tab to the app. It runs only where the extension has
// the site's access.

import { FRAMEWORK_KEY } from "../source/types";

/** When to look again for a framework, after a page loads: a page draws its
 *  components a moment after it loads. */
export const FRAMEWORK_TRIES_MS = [0, 1_000, 3_000, 8_000];

/** The framework the page in `tabId` is a development build of, or null. */
export async function frameworkIn(tabId: number): Promise<string | null> {
  try {
    const target = { tabId, frameIds: [0] };
    await chrome.scripting.executeScript({ target, world: "MAIN", files: ["source.js"] });
    const [ran] = await chrome.scripting.executeScript({
      target,
      world: "MAIN",
      // runs in the page: the detection source.js installed
      func: (key: string) => {
        const detect = (globalThis as Record<symbol, unknown>)[Symbol.for(key)];
        return typeof detect === "function" ? (detect as () => string | null)() : null;
      },
      args: [FRAMEWORK_KEY],
    });
    return typeof ran?.result === "string" ? ran.result : null;
  } catch {
    // no access to the site, or a page the extension cannot script
    return null;
  }
}
