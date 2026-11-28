// Picking on a tab: the worker injects the picker and takes its picks.

import type { Pick, PickSource } from "../shared/pick";
import { readSource } from "./source";
import { LAST_PICK, type PickerCommand, type PickerEvent, type Started } from "../shared/messages";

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
  const command: PickerCommand = { type: "stop-picking" };
  // a tab without the picker has nobody to take the message
  chrome.tabs.sendMessage(tabId, command).catch(() => {});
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
  // a frame of another origin knows its own address, not the page's
  if (sender.frameId && sender.tab?.url) pick.page = { url: sender.tab.url, title: sender.tab.title ?? "" };
  void withSource(pick, sender).then((pick) => chrome.storage.session.set({ [LAST_PICK]: pick }));
}

/** The pick with the source of its element, read in the page's own world. */
async function withSource(pick: Pick, sender: chrome.runtime.MessageSender): Promise<Pick> {
  const tabId = sender.tab?.id;
  if (pick.kind !== "element" || tabId === undefined) return pick;
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [sender.frameId ?? 0] },
      world: "MAIN",
      func: readSource,
      args: [pick.selector],
    });
    return { ...pick, component: (result?.result as PickSource | null) ?? null };
  } catch {
    return pick;
  }
}
