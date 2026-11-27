// The messages between the extension's parts: its pages, its service
// worker, and the picker in a tab.

import type { Probe } from "./app";
import type { Pick } from "./pick";

/** What the extension's pages ask of the service worker. */
export type Request = { type: "probe" } | { type: "start-picking" } | { type: "stop-picking" };

/** Whether picking started on the active tab. */
export type Started = { ok: true } | { ok: false; error: string };

export type Response<R extends Request> = R extends { type: "probe" }
  ? Probe
  : R extends { type: "start-picking" }
    ? Started
    : void;

/** What the picker tells the service worker. */
export type PickerEvent = { type: "picked"; pick: Pick } | { type: "picking-ended" };

/** What the service worker tells the pickers in a tab's frames. */
export type PickerCommand = { type: "stop-picking" };

/** The key in the extension's session storage that holds the last pick. */
export const LAST_PICK = "lastPick";

/** Sends `request` to the service worker and returns its answer. */
export function send<R extends Request>(request: R): Promise<Response<R>> {
  return chrome.runtime.sendMessage(request);
}
