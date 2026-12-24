// Screenshots of a page without what Pinrail draws on it.

import { DRAWINGS } from "../shared/drawings";

/** How long a page has to draw itself without the drawings, at most, in milliseconds. */
export const DRAWN_WITHIN = 2_000;

/** A user style, which wins over the drawings' own important styles. It also
 *  hides a drawing that is added while the screenshot is taken. */
const HIDDEN = `${DRAWINGS.join(", ")} { visibility: hidden !important; }`;

/** The tabs whose drawings are hidden: for how many screenshots, and since when. */
const hiding = new Map<number, { count: number; hidden: Promise<unknown> }>();

const style = (tabId: number) => ({
  target: { tabId, allFrames: true },
  css: HIDDEN,
  origin: "USER" as const,
});

/** Runs in the page: resolves once it has drawn a frame after this call. A
 *  page that is not shown draws none. */
function drawn(): Promise<void> {
  return new Promise((done) => {
    if (document.hidden) done();
    else requestAnimationFrame(() => requestAnimationFrame(() => done()));
  });
}

/** Takes a screenshot of a tab with Pinrail's drawings hidden, and shows
 *  them again after. It is taken once the page has drawn itself without
 *  them, or after `within` milliseconds. */
export async function withoutDrawings<T>(tabId: number, take: () => Promise<T>, within = DRAWN_WITHIN): Promise<T> {
  // a page the extension may not change has no drawings either
  const tab = hiding.get(tabId) ?? { count: 0, hidden: chrome.scripting.insertCSS(style(tabId)).catch(() => {}) };
  tab.count++;
  hiding.set(tabId, tab);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      tab.hidden.then(() => chrome.scripting.executeScript({ target: { tabId }, func: drawn })).catch(() => {}),
      new Promise((later) => (timer = setTimeout(later, within))),
    ]);
    return await take();
  } finally {
    clearTimeout(timer);
    if (!--tab.count) {
      hiding.delete(tabId);
      void chrome.scripting.removeCSS(style(tabId)).catch(() => {});
    }
  }
}
