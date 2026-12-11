// Picking on a tab: the worker injects the picker and takes its picks.

import { pageKey } from "../shared/markers";
import type { Pick, Rect } from "../shared/pick";
import { formatPickMarkdown } from "../shared/pickMarkdown";
import { blobToDataUrl, cropped, inViewport } from "../shared/pickShot";
import { getPickScreenshot } from "../shared/preferences";
import { lookupInPage } from "./source";
import { clearSpotlight } from "./spotlight";
import {
  BATCH,
  PICK_NUMBER_FROM,
  BATCH_MAX,
  LAST_PICK,
  PICK_CROP_PREFIX,
  PICK_PAGE_SHOT,
  type BatchLocateQuery,
  type Batched,
  type Captured,
  type CopiedPick,
  type LocatedBatch,
  type PickPageShot,
  type PickerCommand,
  type PickerEvent,
  type Started,
  type StoredPickCrop,
  PICKING,
} from "../shared/messages";

const CAPTURE_QUOTA_RETRY_MS = 550;

/** Serializes pick capture + BATCH writes so the tab is captured before its pill appears. */
let pickQueue: Promise<void> = Promise.resolve();

/** Count of picks currently being captured and added to BATCH. */
let pendingPicks = 0;

/** Serializes off-screen crop encoding and storage writes after raw tab capture has finished. */
let cropQueue: Promise<void> = Promise.resolve();

async function activeTab(): Promise<number | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab?.id;
}

/** Starts picking on the tab that the person is looking at. */
export async function startPickingOnActiveTab(): Promise<Started> {
  const tabId = await activeTab();
  if (tabId === undefined) return { ok: false, error: "There is no tab to pick from." };
  return startPicking(tabId);
}

/**
 * Injects the picker into the tab's frames. The browser allows it on the
 * pages of this computer, and on other pages after the person presses the
 * shortcut on the tab.
 */
export async function startPicking(tabId: number): Promise<Started> {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["picker.js"] });
    await chrome.storage.session.set({ [PICKING]: tabId });
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "Pinrail cannot pick on this page. On a page that is not on this computer, press Alt+Shift+P first.",
    };
  }
}

/** Ends picking in every frame of the tab. */
export function stopPicking(tabId: number) {
  void chrome.storage.session.set({ [PICKING]: null });
  const command: PickerCommand = { type: "stop-picking" };
  // a tab without the picker has nobody to take the message
  chrome.tabs.sendMessage(tabId, command).catch(() => {});
}

/** Moves the highlight of the active tab's picker to the parent or the child. */
export async function walkPickOnActiveTab(to: "parent" | "child") {
  const tabId = await activeTab();
  const command: PickerCommand = { type: "walk", to };
  // the picker of the frame that has the highlight takes it; the others have none
  if (tabId !== undefined) chrome.tabs.sendMessage(tabId, command).catch(() => {});
}

/** Asks the active tab's picker to copy the currently highlighted element and returns its Markdown. */
export async function copyHoveredOnActiveTab(): Promise<CopiedPick> {
  const tabId = await activeTab();
  if (tabId === undefined) return { ok: false };
  const command: PickerCommand = { type: "copy-hovered" };
  try {
    const answer = (await chrome.tabs.sendMessage(tabId, command)) as CopiedPick | undefined;
    return answer?.ok ? answer : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Enriches a copied pick with its framework source (without adding it to the session batch) and formats Markdown. */
export async function formatCopiedPick(pick: Pick, sender: chrome.runtime.MessageSender): Promise<CopiedPick> {
  if (sender.tab?.id !== undefined) pick.tab_id = sender.tab.id;
  if (sender.frameId && sender.tab?.url) pick.page = { url: sender.tab.url, title: sender.tab.title ?? "" };
  const enriched = await withSource(pick, sender);
  return { ok: true, markdown: formatPickMarkdown(enriched) };
}

/** Ends picking on the tab where it is on, or else on the active tab. */
export async function stopPickingOnActiveTab() {
  const stored = (await chrome.storage.session.get(PICKING))[PICKING] as number | null | undefined;
  const tabId = stored ?? (await activeTab());
  if (tabId !== undefined) stopPicking(tabId);
}

/** Takes what the picker in one of a tab's frames says. */
export function onPickerEvent(event: PickerEvent, sender: chrome.runtime.MessageSender) {
  if (event.type === "picking-ended") {
    if (sender.tab?.id !== undefined) stopPicking(sender.tab.id);
    return;
  }
  const pick = event.pick;
  if (sender.tab?.id !== undefined) pick.tab_id = sender.tab.id;
  // a frame of another origin knows its own address, not the page's
  if (sender.frameId && sender.tab?.url) pick.page = { url: sender.tab.url, title: sender.tab.title ?? "" };
  pendingPicks += 1;
  pickQueue = pickQueue
    .then(() => recordPicked(pick, sender))
    .catch(() => {})
    .finally(() => {
      pendingPicks -= 1;
    });
}

/** Waits for any in-flight pick captures to finish writing BATCH; returns null when none were pending. */
export async function flushPendingPicks(): Promise<Batched[] | null> {
  if (pendingPicks === 0) return null;
  await pickQueue;
  const stored = await chrome.storage.session.get(BATCH);
  return (stored[BATCH] as Batched[] | undefined) ?? [];
}

async function recordPicked(pick: Pick, sender: chrome.runtime.MessageSender) {
  const cropKey = !pick.frame ? `${PICK_CROP_PREFIX}${crypto.randomUUID()}` : undefined;
  // Capture the raw tab bitmap BEFORE adding the pick to BATCH so the user/page cannot scroll or
  // switch tabs out from under captureVisibleTab; crop encoding runs afterwards in `cropQueue`.
  const [enriched, rawShot] = await Promise.all([
    withSource(pick, sender),
    cropKey ? captureRawForPick(sender) : Promise.resolve(null),
  ]);
  if (cropKey && rawShot) {
    const tabId = sender.tab?.id;
    cropQueue = cropQueue.then(() => storePickCrop(enriched, tabId, rawShot, cropKey)).catch(() => {});
  }
  const stored = await chrome.storage.session.get([BATCH, PICK_NUMBER_FROM]);
  const existing = (stored[BATCH] as Batched[] | undefined) ?? [];
  const evicted = existing.length >= BATCH_MAX ? existing.slice(0, existing.length - (BATCH_MAX - 1)) : [];
  const batch = existing.slice(-(BATCH_MAX - 1));
  const number = batch.length ? batch.at(-1)!.number + 1 : ((stored[PICK_NUMBER_FROM] as number | undefined) ?? 1);
  const entry: Batched = {
    number,
    comment: "",
    pick: enriched,
    ...(cropKey && rawShot ? { cropKey } : {}),
  };
  await chrome.storage.session.set({ [LAST_PICK]: enriched, [BATCH]: [...batch, entry] });
  const drop = evicted.map((b) => b.cropKey).filter((k): k is string => !!k);
  if (drop.length) await chrome.storage.session.remove(drop).catch(() => {});
}

/** Captures the active tab's visible bitmap right when a pick is made, or null if skipped. */
async function captureRawForPick(sender: chrome.runtime.MessageSender): Promise<Captured | null> {
  if (!(await getPickScreenshot())) return null;
  const tabId = sender.tab?.id;
  const windowId = sender.tab?.windowId;
  if (tabId === undefined || windowId === undefined) return null;
  return captureTabClean(tabId, windowId, { withoutMarkers: true, withoutOverlay: true, requireTabId: tabId });
}

/** Encodes the pick's crop and fallback viewport screenshot into session storage. */
async function storePickCrop(pick: Pick, tabId: number | undefined, captured: Captured, cropKey: string) {
  if (!captured.ok) {
    const failed: StoredPickCrop = { error: captured.needsPermission ? "needs-permission" : "failed" };
    await chrome.storage.session.set({ [cropKey]: failed }).catch(() => {});
    return;
  }
  try {
    const crop = await cropped(captured.dataUrl, pick);
    if (crop) {
      const value: StoredPickCrop = await blobToDataUrl(crop);
      await chrome.storage.session.set({ [cropKey]: value });
    }
  } catch {
    // Session storage quota or bitmap decode failure must never block picking
  }
  try {
    const pageShot: PickPageShot = {
      dataUrl: captured.dataUrl,
      tabId,
      url: pick.page.url,
      scroll: pick.scroll,
      viewport: pick.viewport,
      device_pixel_ratio: pick.device_pixel_ratio,
      at: Date.now(),
    };
    await chrome.storage.session.set({ [PICK_PAGE_SHOT]: pageShot });
  } catch {
    // Best-effort fallback viewport screenshot
  }
}

/** The pick with the source of its element, read in the page's own world. */
async function withSource(pick: Pick, sender: chrome.runtime.MessageSender): Promise<Pick> {
  const tabId = sender.tab?.id;
  if (pick.kind !== "element" || tabId === undefined) return pick;
  try {
    const found = await lookupInPage(tabId, sender.frameId ?? 0, pick.selector);
    return { ...pick, component: found?.ok ? found.component : null };
  } catch {
    return pick;
  }
}

async function captureVisibleTabWithRetry(windowId: number): Promise<string> {
  try {
    return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(message)) throw e;
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_QUOTA_RETRY_MS));
    return chrome.tabs.captureVisibleTab(windowId, { format: "png" });
  }
}

async function captureTabClean(
  tabId: number | undefined,
  windowId: number,
  options: { withoutMarkers?: boolean; withoutOverlay?: boolean; tabUrl?: string | null; requireTabId?: number },
): Promise<Captured> {
  const hide = (hidden: boolean) => {
    if (tabId === undefined) return Promise.resolve();
    const tasks: Promise<unknown>[] = [];
    if (options.withoutMarkers) {
      tasks.push(chrome.tabs.sendMessage(tabId, { type: "hide-markers", hidden }, { frameId: 0 }).catch(() => {}));
    }
    if (options.withoutOverlay) {
      tasks.push(chrome.tabs.sendMessage(tabId, { type: "hide-overlay", hidden }, { frameId: 0 }).catch(() => {}));
    }
    return Promise.all(tasks);
  };
  try {
    await hide(true);
    if (tabId !== undefined) await clearSpotlight(tabId);
    if (options.requireTabId !== undefined) {
      const [active] = await chrome.tabs.query({ active: true, windowId });
      if (active?.id !== options.requireTabId) {
        void hide(false);
        return { ok: false, error: "Tab is no longer active.", needsPermission: false };
      }
    }
    const dataUrl = await captureVisibleTabWithRetry(windowId).finally(() => void hide(false));
    return { ok: true, dataUrl, tabUrl: options.tabUrl ?? null };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const needsPermission = /permission is required/i.test(message);
    return {
      ok: false,
      error: needsPermission ? "Pinrail needs your permission to capture the tab." : message,
      needsPermission,
    };
  }
}

/** A screenshot of the tab the person looks at. Chrome allows it after the
 *  person invoked the extension on the tab, as with the picking shortcut,
 *  or once they allowed the extension to capture tabs. */
export async function captureActiveTab(withoutMarkers = false): Promise<Captured> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.windowId) return { ok: false, error: "There is no tab to capture.", needsPermission: false };
  return captureTabClean(tab.id, tab.windowId, { withoutMarkers, tabUrl: tab.url ?? null });
}

/** Injected into the active tab at send time to measure each matching pick's live viewport rectangle. */
function locateInPage(
  picks: { number: number; kind: "element" | "region"; selector: string | null; rect: Rect; viewportWidth: number }[],
): {
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  device_pixel_ratio: number;
  rects: { number: number; kind: "element" | "region"; rect: Rect | null }[];
} {
  const find = (selector: string): Element | null => {
    let root: ParentNode = document;
    let element: Element | null = null;
    for (const part of selector.split(" >>> ")) {
      try {
        element = root.querySelector(part);
      } catch {
        return null;
      }
      if (!element) return null;
      root = element.shadowRoot ?? element;
    }
    return element;
  };
  return {
    viewport: { width: innerWidth, height: innerHeight },
    scroll: { x: scrollX, y: scrollY },
    device_pixel_ratio: devicePixelRatio,
    rects: picks.map((p) => {
      if (p.kind === "element" && p.selector) {
        const el = find(p.selector);
        if (!el) return { number: p.number, kind: p.kind, rect: null };
        const r = el.getBoundingClientRect();
        return { number: p.number, kind: p.kind, rect: { x: r.left, y: r.top, width: r.width, height: r.height } };
      }
      // Region picks have no selector to re-measure after a responsive viewport reflow
      if (Math.abs(innerWidth - p.viewportWidth) > 2) {
        return { number: p.number, kind: p.kind, rect: null };
      }
      return {
        number: p.number,
        kind: p.kind,
        rect: { x: p.rect.x - scrollX, y: p.rect.y - scrollY, width: p.rect.width, height: p.rect.height },
      };
    }),
  };
}

/** Live viewport coordinates for the picks in `batch` that belong to the active tab and are visible now. */
export async function locateBatchOnActiveTab(picks: BatchLocateQuery[]): Promise<LocatedBatch | null> {
  // Wait for any in-flight pick-time crop encoding so crops and the fallback page shot are ready in storage
  await pickQueue;
  await cropQueue;
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined || !tab.url) return null;
  const activeKey = pageKey(tab.url);
  const matching = picks.filter((p) => {
    if (p.frame) return false;
    if (p.tabId !== undefined && p.tabId !== tab.id) return false;
    return pageKey(p.url) === activeKey;
  });
  if (!matching.length) return null;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: locateInPage,
      args: [
        matching.map(({ number, kind, selector, rect, viewportWidth }) => ({
          number,
          kind,
          selector,
          rect,
          viewportWidth,
        })),
      ],
    });
    const found = result?.result as ReturnType<typeof locateInPage> | undefined;
    if (!found) return null;
    const visible = found.rects.flatMap((entry) =>
      entry.rect && inViewport(entry.rect, found.viewport)
        ? [{ number: entry.number, kind: entry.kind, rect: entry.rect }]
        : [],
    );
    return {
      tabId: tab.id,
      url: tab.url,
      viewport: found.viewport,
      scroll: found.scroll,
      device_pixel_ratio: found.device_pixel_ratio,
      picks: visible,
    };
  } catch {
    return null;
  }
}

/** Picks the element that DevTools' Elements panel selected on the tab,
 *  which the Elements pane marked: the picker is injected without picking. */
export async function pickInspected(tabId: number): Promise<Started> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        (globalThis as { pinrailPickerQuiet?: boolean }).pinrailPickerQuiet = true;
      },
    });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["picker.js"] });
    const command: PickerCommand = { type: "pick-marked" };
    await chrome.tabs.sendMessage(tabId, command);
    return { ok: true };
  } catch {
    return { ok: false, error: "Pinrail cannot pick on this page." };
  }
}
