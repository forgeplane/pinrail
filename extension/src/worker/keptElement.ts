// The element a command is about, in a browser without a debugger for
// extensions. The functions that a command runs in the page find it as
// `pinrailElement` in the extension's own world, which the page cannot see.

import { CommandError } from "./link";

export type Scope = { pinrailElement?: Element };

/** Runs a function in the extension's own world of the page. */
export async function run<A extends unknown[], R>(
  tabId: number,
  func: (...args: A) => R,
  args: A,
): Promise<Awaited<R>> {
  const [ran] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, func, args });
  const threw = (ran as { error?: { message?: string } } | undefined)?.error;
  if (!ran || threw) throw new CommandError("browser_failed", threw?.message ?? "The page did not answer.");
  return ran.result as Awaited<R>;
}

/** Runs in the page: finds the element and keeps it, and answers how many match. */
function find(parts: string[], name: string): number | "invalid" {
  let root: ParentNode = document;
  let found: Element | null = null;
  let matches = 0;
  try {
    for (const part of parts) {
      matches = root.querySelectorAll(part).length;
      found = root.querySelector(part);
      if (!found) return 0;
      root = found.shadowRoot ?? found;
    }
  } catch {
    return "invalid";
  }
  (globalThis as unknown as Record<string, Element>)[name] = found!;
  return matches;
}

/** Keeps the element a selector names for the functions run after, and answers how many match. */
export async function keepElement(tabId: number, selector: string, name = "pinrailElement"): Promise<number> {
  const matches = await run(tabId, find, [selector.split(">>>").map((part) => part.trim()), name]);
  if (matches === "invalid") throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
  if (!matches) throw new CommandError("not_found", `No element matches ${selector}.`);
  return matches;
}

/** Lets go of the elements kept. */
export async function forgetElement(tabId: number): Promise<void> {
  await run(tabId, () => {
    const kept = globalThis as { pinrailElement?: Element; pinrailTarget?: Element };
    delete kept.pinrailElement;
    delete kept.pinrailTarget;
  }, []).catch(() => {});
}
