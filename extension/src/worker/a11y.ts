// Checks the accessibility of a shared tab's page, or of one element,
// without the browser's debugger: injects a11y.js, which carries axe-core,
// the first time a page is checked.

import { A11Y_KEY, type A11yAnswer, type A11yCheck } from "../a11y/types";
import type { Params } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

/** How many elements of each problem an answer has, unless the agent asks for more. */
const ELEMENTS = 5;
const MAX_ELEMENTS = 100;

/** Calls the check in the page, or answers null when the page does not have it yet. */
async function checkInPage(tabId: number, selector: string | null, limit: number): Promise<A11yAnswer | null> {
  const [ran] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    func: (key: string, selector: string | null, limit: number) => {
      const check = (globalThis as Record<symbol, unknown>)[Symbol.for(key)] as A11yCheck | undefined;
      return check ? check(selector, limit) : null;
    },
    args: [A11Y_KEY, selector, limit],
  });
  return (ran?.result as A11yAnswer | null | undefined) ?? null;
}

export async function runA11yCommand(tabId: number, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim() || null;
  const limit = Math.max(1, Math.min(Number(params.limit) || ELEMENTS, MAX_ELEMENTS));
  let answer = await checkInPage(tabId, selector, limit);
  if (!answer) {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["a11y.js"] });
    answer = await checkInPage(tabId, selector, limit);
  }
  if (!answer) throw new CommandError("browser_failed", "The page did not answer.");
  if (!answer.ok) {
    if (answer.error === "invalid")
      throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
    throw new CommandError("not_found", `No element matches ${selector}.`);
  }
  return { result: { ...(selector ? { selector, matches: answer.matches } : {}), ...answer.report } };
}
