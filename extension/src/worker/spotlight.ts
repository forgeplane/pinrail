// Worker-side controller for "Follow agent": caches the user's setting,
// injects the spotlight script on shared tabs when the agent runs a
// page-reading command, and clears any active spotlight before screenshots
// or when the user turns following off.

import type { Share, ShareSession } from "../shared/share";
import { FOLLOW_AGENT, getFollowAgent, speakerFor, spotlightFor, type SpotlightCommand } from "../shared/spotlight";
import type { Command } from "./link";

let following = true;
let loaded: Promise<void> = Promise.resolve();
/** Tabs that currently have or recently received a spotlight, so clearing is a no-op elsewhere. */
const activeTabs = new Set<number>();

/** Starts tracking the user's "Follow agent" setting and tab closures. */
export function watchSpotlight() {
  loaded = getFollowAgent().then((value) => {
    following = value;
  });
  chrome.storage.local.onChanged.addListener((changes) => {
    if (!changes[FOLLOW_AGENT]) return;
    following = changes[FOLLOW_AGENT].newValue !== false;
    if (!following) void clearAllSpotlights();
  });
  chrome.tabs.onRemoved.addListener((tabId) => {
    activeTabs.delete(tabId);
  });
}

/** Clears any active spotlight on `tabId` (and waits for repaint if visible). */
export async function clearSpotlight(tabId: number) {
  if (!activeTabs.has(tabId)) return;
  activeTabs.delete(tabId);
  const command: SpotlightCommand = { type: "clear-spotlight" };
  await chrome.tabs.sendMessage(tabId, command).catch(() => {});
}

async function clearAllSpotlights() {
  const tabs = [...activeTabs];
  await Promise.all(tabs.map((tabId) => clearSpotlight(tabId)));
}

/** Shows the spotlight on `tabId` for `command` when "Follow agent" is enabled. */
export async function spotlightCommand(tabId: number, command: Command, share: Share, entry: ShareSession) {
  await loaded;
  if (!following) return;
  const sameAgentCount = share.sessions.filter((s) => s.agent === entry.agent).length;
  const who = speakerFor(entry.agent, entry.name, sameAgentCount);
  const spec = spotlightFor(command, who);
  if (!spec) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["spotlight.js"] });
    activeTabs.add(tabId);
    const message: SpotlightCommand = {
      type: "show-spotlight",
      label: spec.label,
      selector: spec.selector,
    };
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // tab closed, navigated away, or cannot be scripted
    activeTabs.delete(tabId);
  }
}
