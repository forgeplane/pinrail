// What a pick holds: the element or the region that the person chose on a
// page, as the picker records it at the time of the click.

/** A rectangle in CSS pixels. */
export type Rect = { x: number; y: number; width: number; height: number };

/** The iframe that holds a picked element. */
export type Frame = {
  /** The iframe's selector in the page, or null when the page is of another origin and hides it. */
  selector: string | null;
  url: string;
};

/** The state of the page around a pick. */
export type PickContext = {
  /** The browser's id of the tab the pick came from. */
  tab_id?: number;
  frame?: Frame;
  /** The pick's rectangle in the coordinates of its document, scrolling included. */
  rect: Rect;
  viewport: { width: number; height: number };
  device_pixel_ratio: number;
  scroll: { x: number; y: number };
  page: { url: string; title: string };
};

/** An element as a selector and the names that identify it. */
export type ElementSummary = {
  /** A CSS selector that matches only this element. Shadow roots are joined with ` >>> `. */
  selector: string;
  tag: string;
  id: string | null;
  classes: string[];
};

export type ElementDetails = ElementSummary & {
  attributes: Record<string, string>;
  text: string;
  html: string;
  role: string | null;
  name: string | null;
  styles: Record<string, string>;
};

/** Where an element comes from, when a framework's development build says. */
export type PickSource = {
  framework: string;
  names: string[];
  file: string | null;
  line: number | null;
  column: number | null;
  /** where the nearest component is used, when the framework records it */
  caller?: { file: string; line: number | null };
};

export type ElementPick = PickContext & ElementDetails & { kind: "element"; component?: PickSource | null };

/** A rectangle drawn on the page, with the elements that it mostly covers. */
export type RegionPick = PickContext & { kind: "region"; elements: ElementSummary[] };

export type Pick = ElementPick | RegionPick;
