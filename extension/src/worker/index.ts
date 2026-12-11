// The service worker: it talks to the Pinrail app for the extension's
// pages, opens the side panel from the toolbar button, and starts the
// picker on a tab.

import { probe, savedPort } from "../shared/app";
import type { PickerEvent, Request } from "../shared/messages";
import { reloadOnRebuild } from "../shared/devReload";
import { watchBadge } from "./badge";
import { clearMarkers, locateMarkers, showMarkers, showPick, watchMarkers } from "./markers";
import {
  captureActiveTab,
  copyHoveredOnActiveTab,
  flushPendingPicks,
  formatCopiedPick,
  locateBatchOnActiveTab,
  onPickerEvent,
  pickInspected,
  startPicking,
  startPickingOnActiveTab,
  stopPickingOnActiveTab,
  walkPickOnActiveTab,
} from "./picking";
import { watchSharing } from "./sharing";
import { watchSpotlight } from "./spotlight";

chrome.runtime.onInstalled.addListener(() => {
  // Chrome's side panel; Firefox shows the panel in its sidebar instead
  void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true });
});

watchBadge();
// in Firefox the toolbar button opens and closes the sidebar
const sidebar = (globalThis as { browser?: { sidebarAction?: { toggle(): Promise<void> } } }).browser?.sidebarAction;
if (sidebar) chrome.action.onClicked.addListener(() => void sidebar.toggle());
watchMarkers();
watchSpotlight();
watchSharing();
reloadOnRebuild({ page: false });

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "pick" && tab?.id !== undefined) void startPicking(tab.id);
});

chrome.runtime.onMessage.addListener((message: Request | PickerEvent, sender, reply) => {
  // only the extension's own pages and its picker talk to the worker
  if (sender.id !== chrome.runtime.id) return false;
  switch (message.type) {
    case "probe":
      void savedPort()
        .then((port) => probe(port))
        .then(reply);
      return true;
    case "start-picking":
      void startPickingOnActiveTab().then(reply);
      return true;
    case "show-markers":
      void showMarkers(message.url, message.markers).then(() => reply());
      return true;
    case "clear-markers":
      void clearMarkers(message.url).then(() => reply());
      return true;
    case "pick-inspected":
      void pickInspected(message.tabId).then(reply);
      return true;
    case "flush-picks":
      void flushPendingPicks().then(reply);
      return true;
    case "locate-batch":
      void locateBatchOnActiveTab(message.picks).then(reply);
      return true;
    case "locate-markers":
      void locateMarkers().then(reply);
      return true;
    case "show-pick":
      void showPick(message.url, message.marker).then(reply);
      return true;
    case "capture":
      void captureActiveTab(message.withoutMarkers).then(reply);
      return true;
    case "stop-picking":
      void stopPickingOnActiveTab();
      return false;
    case "walk-pick":
      void walkPickOnActiveTab(message.to);
      return false;
    case "copy-hovered-pick":
      void copyHoveredOnActiveTab().then(reply);
      return true;
    case "copy-pick":
      void formatCopiedPick(message.pick, sender).then(reply);
      return true;
    case "picked":
    case "picking-ended":
      onPickerEvent(message, sender);
      return false;
  }
});
