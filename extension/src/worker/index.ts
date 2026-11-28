// The service worker: it talks to the Pinrail app for the extension's
// pages, opens the side panel from the toolbar button, and starts the
// picker on a tab.

import { probe, savedPort } from "../shared/app";
import type { PickerEvent, Request } from "../shared/messages";
import { reloadOnRebuild } from "../shared/devReload";
import { watchBadge } from "./badge";
import {
  captureActiveTab,
  onPickerEvent,
  startPicking,
  startPickingOnActiveTab,
  stopPickingOnActiveTab,
} from "./picking";

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

watchBadge();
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
    case "capture":
      void captureActiveTab().then(reply);
      return true;
    case "stop-picking":
      void stopPickingOnActiveTab();
      return false;
    case "picked":
    case "picking-ended":
      onPickerEvent(message, sender);
      return false;
  }
});
