// Pictures of a tab that never show another tab, or a page of the tab that
// they may not show. Chrome pictures whichever tab is in front of a window
// by the time it takes the picture, so the tab is watched meanwhile.

/** Whether a page may be in the picture, by its address: undefined when
 *  Chrome does not let the extension read it. */
export type MayShow = (url: string | undefined) => boolean;

/** The tab left the front, or the page the picture may show. It names no address. */
export class LeftTab extends Error {
  constructor() {
    super("The tab changed while its screenshot was taken.");
  }
}

/** Runs `work` on a tab, and throws LeftTab instead of answering when the
 *  tab showed another page at any time from just before it until just after
 *  it, or, with `inFront`, was not the one in front of its window. */
export async function whileOn<T>(
  tabId: number,
  mayShow: MayShow,
  work: (tab: chrome.tabs.Tab) => Promise<T>,
  { inFront = false } = {},
): Promise<T> {
  // what a look before and after would miss: the tab left, and came back
  let moved = false;
  const covered = new Set<number>();
  const onActivated = (info: { tabId: number; windowId: number }) => {
    if (info.tabId !== tabId) covered.add(info.windowId);
  };
  const onUpdated = (id: number, changed: { url?: string; status?: string }, tab: chrome.tabs.Tab) => {
    if (id !== tabId) return;
    // Chrome names no address for a site the extension may not read, only that it loads
    if (changed.url !== undefined || changed.status === "loading") moved ||= !mayShow(changed.url ?? tab.url);
  };
  chrome.tabs.onActivated.addListener(onActivated);
  chrome.tabs.onUpdated.addListener(onUpdated);
  try {
    const before = await chrome.tabs.get(tabId);
    const left = async () => {
      const now = await chrome.tabs.get(tabId).catch(() => null);
      if (moved || (now && !mayShow(now.url))) return true;
      return inFront && (!now?.active || now.windowId !== before.windowId || covered.has(before.windowId));
    };
    if (await left()) throw new LeftTab();
    let answer: T;
    try {
      answer = await work(before);
    } catch (error) {
      // Chrome's own words can hold the address of the page the tab went to
      throw (await left()) ? new LeftTab() : error;
    }
    if (await left()) throw new LeftTab();
    return answer;
  } finally {
    chrome.tabs.onActivated.removeListener(onActivated);
    chrome.tabs.onUpdated.removeListener(onUpdated);
  }
}

/** Pictures what a tab in front shows, as a PNG data URL, with the address
 *  of the page. Throws LeftTab when the picture could show anything else. */
export function pictureOf(tabId: number, mayShow: MayShow): Promise<{ dataUrl: string; url: string | undefined }> {
  return whileOn(
    tabId,
    mayShow,
    async (tab) => ({
      dataUrl: await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }),
      url: tab.url,
    }),
    { inFront: true },
  );
}
