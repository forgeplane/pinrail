// Picking on a tab: the worker injects the picker and takes its picks.

import type { Pick } from "../shared/pick";
import { formatPickMarkdown } from "../shared/pickMarkdown";
import { lookupSource, type SourceLookup } from "./source";
import { clearSpotlight } from "./spotlight";
import {
  BATCH,
  BATCH_MAX,
  LAST_PICK,
  type Batched,
  type Captured,
  type CopiedPick,
  type PickerCommand,
  type PickerEvent,
  type Started,
  PICKING,
} from "../shared/messages";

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

export async function stopPickingOnActiveTab() {
  const tabId = await activeTab();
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
  void withSource(pick, sender).then(async (pick) => {
    const stored = await chrome.storage.session.get(BATCH);
    const batch = ((stored[BATCH] as Batched[] | undefined) ?? []).slice(-(BATCH_MAX - 1));
    const number = (batch.at(-1)?.number ?? 0) + 1;
    await chrome.storage.session.set({ [LAST_PICK]: pick, [BATCH]: [...batch, { number, comment: "", pick }] });
  });
}

/** The pick with the source of its element, read in the page's own world. */
async function withSource(pick: Pick, sender: chrome.runtime.MessageSender): Promise<Pick> {
  const tabId = sender.tab?.id;
  if (pick.kind !== "element" || tabId === undefined) return pick;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [sender.frameId ?? 0] },
      world: "MAIN",
      func: lookupSource,
      args: [pick.selector],
    });
    const found = result?.result as SourceLookup | undefined;
    return { ...pick, component: found?.ok ? found.component : null };
  } catch {
    return pick;
  }
}

/** A screenshot of the tab the person looks at. Chrome allows it after the
 *  person invoked the extension on the tab, as with the picking shortcut,
 *  or once they allowed the extension to capture tabs. */
export async function captureActiveTab(withoutMarkers = false): Promise<Captured> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.windowId) return { ok: false, error: "There is no tab to capture.", needsPermission: false };
  const hide = (hidden: boolean) =>
    tab.id !== undefined && withoutMarkers
      ? chrome.tabs.sendMessage(tab.id, { type: "hide-markers", hidden }).catch(() => {})
      : Promise.resolve();
  try {
    await hide(true);
    if (tab.id !== undefined) await clearSpotlight(tab.id);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).finally(() => hide(false));
    return { ok: true, dataUrl, tabUrl: tab.url ?? null };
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
