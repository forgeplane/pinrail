// Reads the source of an element in a tab: injects source.js into the
// page's own world, where a framework's development build leaves what it
// knows, and calls the lookup it installs there.

import { SOURCE_KEY, type SourceLookup } from "../source/types";

/** The source of the element `selector` names in a frame of the tab, or
 *  undefined when the page did not answer. */
export async function lookupInPage(
  tabId: number,
  frameId: number,
  selector: string,
): Promise<SourceLookup | undefined> {
  const target = { tabId, frameIds: [frameId] };
  await chrome.scripting.executeScript({ target, world: "MAIN", files: ["source.js"] });
  const [ran] = await chrome.scripting.executeScript({
    target,
    world: "MAIN",
    // runs in the page: the lookup source.js installed
    // the lookup may fetch a source map; executeScript waits for its promise
    func: (key: string, selector: string) => {
      const lookup = (globalThis as Record<symbol, unknown>)[Symbol.for(key)];
      return typeof lookup === "function" ? (lookup as (s: string) => Promise<unknown>)(selector) : undefined;
    },
    args: [SOURCE_KEY, selector],
  });
  return ran?.result as SourceLookup | undefined;
}
