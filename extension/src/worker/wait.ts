// Waits for an element or text to appear on (or disappear from) a shared tab.
// Runs in the page's MAIN world via chrome.scripting.executeScript so light
// capture never attaches Chrome's debugger or flashes the debugging bar.

import type { Params } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

const POLL_MS = 150;
const MAX_WAIT_MS = 20_000;

type ProbeResult =
  { ok: false; error: "invalid" } | { ok: true; matched: boolean; matches?: number; elementText?: string };

/** Self-contained page probe: must have no outer imports because Chrome serializes it into MAIN world. */
export function probeWaitCondition(
  selector: string | null,
  textFilter: string | null,
  visibleOnly: boolean,
  gone: boolean,
): ProbeResult {
  const isVisible = (el: Element): boolean => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const queryAll = (sel: string): Element[] | null => {
    const parts = sel.split(">>>").map((p) => p.trim());
    if (parts.some((p) => !p)) return null;
    let roots: ParentNode[] = [document];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const next: Element[] = [];
      for (const root of roots) {
        try {
          next.push(...Array.from(root.querySelectorAll(part)));
        } catch {
          return null;
        }
      }
      if (i === parts.length - 1) return next;
      roots = next.map((el) => el.shadowRoot ?? el);
      if (roots.length === 0) return [];
    }
    return [];
  };

  let present = false;
  let matches = 0;
  let elementText: string | undefined;

  if (selector !== null) {
    const found = queryAll(selector);
    if (found === null) return { ok: false, error: "invalid" };
    const eligible = found.filter((el) => {
      if (visibleOnly && !isVisible(el)) return false;
      if (textFilter !== null) {
        const content = (el instanceof HTMLElement ? el.innerText : el.textContent) ?? el.textContent ?? "";
        return content.includes(textFilter);
      }
      return true;
    });
    matches = eligible.length;
    present = eligible.length > 0;
    if (eligible[0]) {
      const content =
        (eligible[0] instanceof HTMLElement ? eligible[0].innerText : eligible[0].textContent) ??
        eligible[0].textContent ??
        "";
      elementText = content.replace(/\s+/g, " ").trim().slice(0, 120);
    }
  } else if (textFilter !== null) {
    const bodyText = document.body?.innerText ?? document.documentElement?.textContent ?? "";
    present = bodyText.includes(textFilter);
  }

  return {
    ok: true,
    matched: gone ? !present : present,
    ...(selector !== null ? { matches } : {}),
    ...(elementText !== undefined ? { elementText } : {}),
  };
}

/** Polls the tab until the selector/text condition holds or `timeout_ms` expires. */
export async function runWaitCommand(tabId: number, params: Params): Promise<CommandResult> {
  const selector = typeof params.selector === "string" && params.selector.trim() ? params.selector.trim() : null;
  const textFilter = typeof params.text === "string" && params.text.length > 0 ? params.text : null;
  if (selector === null && textFilter === null) {
    throw new CommandError("invalid", "Provide a selector or --text to wait for.");
  }
  const visible = Boolean(params.visible);
  const gone = Boolean(params.gone);
  const timeoutMs = Math.max(0, Math.min(Number(params.timeout_ms) || 10_000, MAX_WAIT_MS));

  const started = Date.now();
  const deadline = started + timeoutMs;

  for (;;) {
    let probed: ProbeResult | undefined;
    try {
      const [ran] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        world: "MAIN",
        func: probeWaitCondition,
        args: [selector, textFilter, visible, gone],
      });
      probed = ran?.result as ProbeResult | undefined;
    } catch {
      // Transient navigation/frame reload error: keep polling until deadline
      probed = undefined;
    }

    if (probed) {
      if (!probed.ok) {
        throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
      }
      if (probed.matched) {
        return {
          result: {
            matched: true,
            elapsed_ms: Date.now() - started,
            ...(selector !== null ? { selector, matches: probed.matches } : {}),
            ...(textFilter !== null ? { text: textFilter } : {}),
            visible,
            gone,
            ...(probed.elementText !== undefined ? { element_text: probed.elementText } : {}),
          },
        };
      }
    }

    const left = deadline - Date.now();
    if (left <= 0) {
      return {
        result: {
          matched: false,
          elapsed_ms: Date.now() - started,
          ...(selector !== null ? { selector } : {}),
          ...(textFilter !== null ? { text: textFilter } : {}),
          visible,
          gone,
        },
      };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_MS, left)));
  }
}
