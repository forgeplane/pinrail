// Scrolls the shared tab in the page itself, without the debugger: an
// element into view, the page or a scrollable element by an amount, or to
// its top or bottom. Scrolling moves only the view, so it is a read.

import type { Params } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

type Scrolled =
  | { ok: false; error: "invalid" | "not_found" }
  | {
      ok: true;
      matches: number;
      scrolled: "page" | "element";
      x: number;
      y: number;
      max_y: number;
    };

/** Runs in the page: scrolls as asked and answers where the view ended up. */
export function scrollInPage(selector: string | null, by: number | null, to: "top" | "bottom" | null): Scrolled {
  let element: Element | null = null;
  let matches = 0;
  if (selector !== null) {
    let roots: ParentNode[] = [document];
    let found: Element[] = [];
    try {
      for (const part of selector.split(">>>").map((p) => p.trim())) {
        found = roots.flatMap((root) => Array.from(root.querySelectorAll(part)));
        roots = found.map((el) => el.shadowRoot).filter((root): root is ShadowRoot => root !== null);
      }
    } catch {
      return { ok: false, error: "invalid" };
    }
    if (found.length === 0) return { ok: false, error: "not_found" };
    element = found[0];
    matches = found.length;
  }
  const page = document.scrollingElement ?? document.documentElement;
  const moved = by === null && to === null ? null : (element ?? page);
  if (moved === null) element!.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  else if (by !== null) moved.scrollBy({ top: by, behavior: "instant" });
  else moved.scrollTo({ top: to === "top" ? 0 : moved.scrollHeight, behavior: "instant" });
  const inElement = moved !== null && moved !== page;
  const view = inElement ? moved : page;
  return {
    ok: true,
    matches,
    scrolled: inElement ? "element" : "page",
    x: Math.round(view.scrollLeft),
    y: Math.round(view.scrollTop),
    max_y: Math.max(0, Math.round(view.scrollHeight - view.clientHeight)),
  };
}

export async function runScrollCommand(tabId: number, params: Params): Promise<CommandResult> {
  const selector = typeof params.selector === "string" && params.selector.trim() ? params.selector.trim() : null;
  const by = typeof params.by === "number" ? params.by : null;
  const to = params.to === "top" || params.to === "bottom" ? params.to : null;
  if (selector === null && by === null && to === null)
    throw new CommandError("invalid", "Name an element to scroll to, or give --by or --to.");
  const [ran] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] },
    world: "MAIN",
    func: scrollInPage,
    args: [selector, by, to],
  });
  const scrolled = ran?.result as Scrolled | undefined;
  if (!scrolled) throw new CommandError("browser_failed", "The page did not answer.");
  if (!scrolled.ok) {
    if (scrolled.error === "invalid")
      throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
    throw new CommandError("not_found", `No element matches ${selector}.`);
  }
  const { ok: _ok, matches, ...where } = scrolled;
  return { result: { ...(selector !== null ? { selector, matches } : {}), ...where } };
}
