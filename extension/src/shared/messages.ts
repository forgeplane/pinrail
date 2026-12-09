// The messages between the extension's parts: its pages, its service
// worker, and the picker in a tab.

import type { Probe } from "./app";
import type { Located, Marker } from "./markers";
import type { Pick } from "./pick";

/** What the extension's pages ask of the service worker. */
export type Request =
  | { type: "probe" }
  | { type: "start-picking" }
  | { type: "stop-picking" }
  /** moves the highlight to the parent or back to the child, from the panel */
  | { type: "walk-pick"; to: "parent" | "child" }
  /** copies the currently highlighted pick on the active tab, when the panel holds keyboard focus */
  | { type: "copy-hovered-pick" }
  /** enriches a pick with its framework source and formats it as Markdown for clipboard copy */
  | { type: "copy-pick"; pick: Pick }
  | { type: "capture"; withoutMarkers?: boolean }
  | { type: "show-markers"; url: string; markers: Marker[] }
  | { type: "clear-markers"; url: string }
  | { type: "locate-markers" }
  | { type: "pick-inspected"; tabId: number };

/** A screenshot of the visible tab, as a PNG data URL, or why there is none. */
export type Captured =
  { ok: true; dataUrl: string; tabUrl: string | null } | { ok: false; error: string; needsPermission: boolean };

/** Whether picking started on the active tab. */
export type Started = { ok: true } | { ok: false; error: string };

/** Enriched Markdown context for a copied pick. */
export type CopiedPick = { ok: true; markdown: string } | { ok: false };

export type Response<R extends Request> = R extends { type: "probe" }
  ? Probe
  : R extends { type: "start-picking" } | { type: "pick-inspected" }
    ? Started
    : R extends { type: "copy-pick" } | { type: "copy-hovered-pick" }
      ? CopiedPick
      : R extends { type: "capture" }
        ? Captured
        : R extends { type: "locate-markers" }
          ? Located | null
          : void;

/** What the picker tells the service worker. */
export type PickerEvent = { type: "picked"; pick: Pick } | { type: "picking-ended" };

/**
 * What the picker sends the side panel's message box after a pick, while
 * the page has the keyboard: Chrome gives it to the page with the click of
 * the pick, and a side panel cannot take it back. `typing-to` asks whether
 * a message box in the page's window takes the keys; `typed` is a key, as
 * the text it types or the key that edits; `typing-ended` says the page has
 * its keys back.
 */
export type TypingEvent =
  | { type: "typing-to" }
  | { type: "typed"; key: { text: string } | { edit: "Backspace" | "Enter" | "Shift+Enter" } }
  | { type: "typing-ended" };

/** What the service worker tells the pickers in a tab's frames. */
export type PickerCommand =
  | { type: "stop-picking" }
  | { type: "pick-marked" }
  | { type: "walk"; to: "parent" | "child" }
  | { type: "copy-hovered" };

/** The key in the extension's session storage that holds the tab being picked on, or null. */
export const PICKING = "picking";

/** The key in the extension's session storage that holds the last pick. */
export const LAST_PICK = "lastPick";

/** The key that holds the batch of picks not sent yet, numbered from 1. */
export const BATCH = "batch";

/** A pick in the batch, with its number and the person's comment. */
export type Batched = { number: number; comment: string; pick: Pick };

/** The most picks a batch holds. */
export const BATCH_MAX = 12;

/** Sends `request` to the service worker and returns its answer. */
export function send<R extends Request>(request: R): Promise<Response<R>> {
  return chrome.runtime.sendMessage(request);
}
