// The markers of sent picks, between the worker and the markers script.

import type { Rect } from "./pick";

/** A sent pick's marker: found by its selector, or, for a region, at its rectangle in the page. */
export type Marker = { number: number; selector: string | null; rect: Rect };

/** Where each marker's pick is in the viewport now; null and lost when its selector matches nothing. */
export type Located = {
  viewport: { width: number; height: number };
  device_pixel_ratio: number;
  picks: { number: number; rect: Rect | null; lost: boolean }[];
};

export type MarkerCommand =
  | { type: "set-markers"; markers: Marker[] }
  | { type: "locate-markers" }
  | { type: "hide-markers"; hidden: boolean }
  | { type: "show-pick"; marker: Marker };

/** The key of the markers in session storage, by the page's address without its fragment. */
export const MARKERS = "markers";

/** A page's address as markers are kept by it. */
export const pageKey = (url: string) => url.split("#")[0];

/** What showing a sent pick on the page did: showed it, or found another
 *  page in the tab, or no such element on the page. */
export type PickShown = "shown" | "elsewhere" | "gone";
