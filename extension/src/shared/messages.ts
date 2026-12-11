// The messages between the extension's parts: its pages, its service
// worker, and the picker in a tab.

import type { Probe } from "./app";
import type { Located, Marker, PickShown } from "./markers";
import type { Pick, Rect } from "./pick";

/** A batched pick sent to the worker to locate on the active tab at send time. */
export type BatchLocateQuery = {
  number: number;
  kind: Pick["kind"];
  selector: string | null;
  rect: Rect;
  viewportWidth: number;
  frame?: boolean;
  tabId?: number;
  url: string;
};

/** Live viewport coordinates of a batch's picks on the active tab at send time. */
export type LocatedBatch = {
  tabId: number;
  url: string;
  viewport: { width: number; height: number };
  scroll: { x: number; y: number };
  device_pixel_ratio: number;
  picks: { number: number; kind: Pick["kind"]; rect: Rect }[];
};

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
  | { type: "flush-picks" }
  | { type: "locate-batch"; picks: BatchLocateQuery[] }
  | { type: "show-markers"; url: string; markers: Marker[] }
  | { type: "clear-markers"; url: string }
  | { type: "locate-markers" }
  /** scrolls the active tab to a sent pick and flashes it */
  | { type: "show-pick"; url: string; marker: Marker }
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
        : R extends { type: "flush-picks" }
          ? Batched[] | null
          : R extends { type: "locate-batch" }
            ? LocatedBatch | null
            : R extends { type: "locate-markers" }
              ? Located | null
              : R extends { type: "show-pick" }
                ? PickShown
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
  | { type: "copy-hovered" }
  | { type: "hide-overlay"; hidden: boolean };

/** The key in the extension's session storage that holds the tab being picked on, or null. */
export const PICKING = "picking";

/** The key in the extension's session storage that holds the last pick. */
export const LAST_PICK = "lastPick";

/** The key that holds the batch of picks not sent yet. */
export const BATCH = "batch";

/** The key that holds the number a new batch starts from: the next number
 *  of the session the side panel shows, as pick numbers count across a
 *  session, or 1 for a new session. */
export const PICK_NUMBER_FROM = "pickNumberFrom";

/** Prefix for per-pick cropped PNG data URLs kept in session storage until sent or removed. */
export const PICK_CROP_PREFIX = "pickCrop:";

/** Key for the most recent pick-time viewport screenshot, reused or used as fallback at send time. */
export const PICK_PAGE_SHOT = "pickPageShot";

/** Full-viewport PNG captured when a pick was made, with its tab, scroll and viewport metadata. */
export type PickPageShot = {
  dataUrl: string;
  tabId?: number;
  url: string;
  scroll: { x: number; y: number };
  viewport: { width: number; height: number };
  device_pixel_ratio: number;
  at: number;
};

/** Stored per-pick crop in session storage: PNG data URL on success, or why capture failed. */
export type StoredPickCrop = string | { error: "needs-permission" | "failed" };

/** A pick in the batch, with its number and the person's comment. */
export type Batched = {
  number: number;
  comment: string;
  pick: Pick;
  /** Session-storage key for the PNG crop captured when this pick was made. */
  cropKey?: string;
};

/** The most picks a batch holds. */
export const BATCH_MAX = 12;

/** Sends `request` to the service worker and returns its answer. */
export function send<R extends Request>(request: R): Promise<Response<R>> {
  return chrome.runtime.sendMessage(request);
}
