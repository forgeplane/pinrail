// The markers of sent picks: kept per page, drawn by the markers script on
// the tab that shows the page, and drawn again when the page loads again.

import { MARKERS, pageKey, type Located, type Marker, type MarkerCommand } from "../shared/markers";

async function all(): Promise<Record<string, Marker[]>> {
  return ((await chrome.storage.session.get(MARKERS))[MARKERS] as Record<string, Marker[]> | undefined) ?? {};
}

/** Draws `markers` on the tab, injecting the markers script first. */
async function draw(tabId: number, markers: Marker[]) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["markers.js"] });
    const command: MarkerCommand = { type: "set-markers", markers };
    await chrome.tabs.sendMessage(tabId, command);
  } catch {
    // a page the extension may not reach keeps no markers
  }
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

/** Keeps the markers of `url`'s page, and draws them if the active tab shows it. */
export async function showMarkers(url: string, markers: Marker[]) {
  const key = pageKey(url);
  await chrome.storage.session.set({ [MARKERS]: { ...(await all()), [key]: markers } });
  const tab = await activeTab();
  if (tab?.id !== undefined && tab.url && pageKey(tab.url) === key) await draw(tab.id, markers);
}

/** Removes the markers of `url`'s page. */
export async function clearMarkers(url: string) {
  const kept = await all();
  delete kept[pageKey(url)];
  await chrome.storage.session.set({ [MARKERS]: kept });
  const tab = await activeTab();
  if (tab?.id !== undefined && tab.url && pageKey(tab.url) === pageKey(url)) await draw(tab.id, []);
}

/** Where the active tab's markers' picks are now, or null when it has none. */
export async function locateMarkers(): Promise<Located | null> {
  const tab = await activeTab();
  if (tab?.id === undefined || !tab.url || !(await all())[pageKey(tab.url)]) return null;
  try {
    const command: MarkerCommand = { type: "locate-markers" };
    return (await chrome.tabs.sendMessage(tab.id, command)) as Located;
  } catch {
    return null;
  }
}

/** Draws a page's markers again each time it loads, as after a reload. */
export function watchMarkers() {
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status !== "complete" || !tab.url) return;
    void all().then((kept) => {
      const markers = kept[pageKey(tab.url!)];
      if (markers?.length) void draw(tabId, markers);
    });
  });
}
