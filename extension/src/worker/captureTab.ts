// Screenshots in Firefox, which pictures any area of a page for the
// extension, on the screen or not, and also in a tab that is not in front.

import { forgetElement, keepElement, run } from "./keptElement";
import { CommandError, type CommandResult } from "./link";
import type { Params } from "./debuggee";
import { frameElement, hideFixed, IMAGES_WITHIN, showFixed } from "./framing";

type Area = { x: number; y: number; width: number; height: number };
type Page = { area: Area; ratio: number };

/** Firefox's own call, which Chrome does not have. */
const captureTab = (tabId: number, options: { format: "png"; rect: Area; scale: number }) =>
  (chrome.tabs as unknown as { captureTab(tabId: number, options: object): Promise<string> }).captureTab(
    tabId,
    options,
  );

/** The most bytes of a screenshot, past which it is scaled down. */
const MAX_SCREENSHOT = 4 * 1024 * 1024;
/** The tallest picture, in CSS pixels; a taller element is cut at its bottom. */
const MAX_HEIGHT = 16_000;
/** The most pixels a picture has before it is scaled down. */
const MAX_PIXELS = 40_000_000;

/** Runs in the page: the area to picture, of the element kept, the whole page or the screen. */
function measure(whole: boolean): Page {
  const pictured = (globalThis as { pinrailElement?: Element }).pinrailElement;
  const root = document.documentElement;
  const box = pictured?.getBoundingClientRect();
  const area = box
    ? { x: box.x + scrollX, y: box.y + scrollY, width: box.width, height: box.height }
    : whole
      ? { x: 0, y: 0, width: root.scrollWidth, height: root.scrollHeight }
      : { x: scrollX, y: scrollY, width: root.clientWidth, height: innerHeight };
  return { area, ratio: devicePixelRatio };
}

/** Runs in the page: scrolls to its top, where a sticky header belongs, and answers where it was. */
function toTop(): number[] {
  const was = [scrollX, scrollY];
  scrollTo({ left: 0, top: 0, behavior: "instant" });
  return was;
}

/** Takes a screenshot of the screen, the page or an element. An element is
 *  left in view, as the person's Follow agent shows it. */
export async function captureScreenshot(tabId: number, params: Params): Promise<CommandResult> {
  const selector = params.selector ? String(params.selector) : null;
  let loading = 0;
  let back: number[] | null = null;
  try {
    if (selector) {
      await keepElement(tabId, selector);
      loading = await run(tabId, frameElement, [IMAGES_WITHIN, 0]);
      await run(tabId, hideFixed, []);
    } else if (params.full_page) back = await run(tabId, toTop, []);
    const { area, ratio } = await run(tabId, measure, [Boolean(params.full_page)]);
    if (area.width < 1 || area.height < 1)
      throw new CommandError("invalid", `The element ${selector ?? "body"} is not shown, so it has no picture.`);
    const cut = area.height > MAX_HEIGHT;
    if (cut) area.height = MAX_HEIGHT;
    let scale = Math.min(1, Math.sqrt(MAX_PIXELS / (area.width * area.height * ratio ** 2)));
    for (;;) {
      const url = await captureTab(tabId, { format: "png", rect: area, scale: ratio * scale });
      const binary = new Uint8Array(await (await fetch(url)).arrayBuffer());
      if (binary.length > MAX_SCREENSHOT && scale > 0.125) {
        scale /= 2;
        continue;
      }
      return {
        result: {
          width: Math.round(area.width),
          height: Math.round(area.height),
          scale,
          scaled_down: scale < 1,
          bytes: binary.length,
          ...(cut ? { cut: true } : {}),
          ...(loading ? { images_loading: loading } : {}),
        },
        binary,
      };
    }
  } finally {
    await run(tabId, showFixed, []).catch(() => {});
    await forgetElement(tabId);
    if (back)
      await run(tabId, (left: number, top: number) => scrollTo({ left, top, behavior: "instant" }), [
        back[0],
        back[1],
      ]).catch(() => {});
  }
}
