// The service worker: it talks to the Pinrail app for the extension's
// pages, and opens the side panel from the toolbar button.

import { probe, savedPort } from "../shared/app";
import type { Request } from "../shared/messages";

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.runtime.onMessage.addListener((request: Request, sender, reply) => {
  // only the extension's own pages talk to the worker
  if (sender.id !== chrome.runtime.id) return false;
  if (request.type === "probe") {
    void savedPort()
      .then((port) => probe(port))
      .then(reply);
    return true;
  }
  return false;
});
