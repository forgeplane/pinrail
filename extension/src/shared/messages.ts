// The messages that the extension's pages send to its service worker.

import type { Probe } from "./app";

export type Request = { type: "probe" };

export type Response<R extends Request> = R extends { type: "probe" } ? Probe : never;

/** Sends `request` to the service worker and returns its answer. */
export function send<R extends Request>(request: R): Promise<Response<R>> {
  return chrome.runtime.sendMessage(request);
}
