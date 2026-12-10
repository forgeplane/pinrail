import { describe, expect, it } from "vitest";
import {
  MESSAGE_MAX,
  REUSE_SHOT_MS,
  canReusePageShot,
  feedbackMessage,
  inShot,
  inViewport,
  marksForPageShot,
} from "../src/panel/feedback";
import type { Batched, LocatedBatch, PickPageShot } from "../src/shared/messages";
import type { ElementPick, RegionPick } from "../src/shared/pick";

const context = {
  viewport: { width: 1440, height: 900 },
  device_pixel_ratio: 2,
  scroll: { x: 0, y: 100 },
  page: { url: "http://localhost:5173/settings?tab=plugins", title: "Settings" },
};

const button: ElementPick = {
  ...context,
  kind: "element",
  rect: { x: 40, y: 300, width: 112, height: 31 },
  selector: "form.settings > div.actions > button.save",
  tag: "button",
  id: null,
  classes: ["save"],
  attributes: {},
  text: "Save changes",
  html: "",
  role: "button",
  name: "Save changes",
  styles: {},
  component: { framework: "react", names: ["SaveButton"], file: "/src/settings/SaveButton.tsx", line: 12, column: 5 },
};

const region: RegionPick = {
  ...context,
  kind: "region",
  rect: { x: 820, y: 140, width: 310, height: 48 },
  elements: [
    { selector: "input.search", tag: "input", id: null, classes: ["search"] },
    { selector: "div.filters", tag: "div", id: null, classes: ["filters"] },
  ],
};

const batch: Batched[] = [
  { number: 1, comment: "It wraps onto two lines.", pick: button },
  { number: 3, comment: "More space here.", pick: region },
];

describe("feedbackMessage", () => {
  it("names each pick's page on its tag, then the screenshot", () => {
    const text = 'Make <pinrail-pick n="1" label="button.save">form.settings > button.save</pinrail-pick> shorter.';
    expect(feedbackMessage(text, batch, "/data/sessions/ses_1/files/feedback.png")).toBe(
      [
        'Make <pinrail-pick n="1" label="button.save" url="http://localhost:5173/settings?tab=plugins">form.settings > button.save</pinrail-pick> shorter.',
        "",
        "/data/sessions/ses_1/files/feedback.png",
      ].join("\n"),
    );
  });

  it("keeps a recording's tag beside the picks", () => {
    const recording =
      '<pinrail-recording n="1" label="5 steps · 2 s" url="http://localhost:5173/">pinrail browser recording 1</pinrail-recording>';
    const text = `Make <pinrail-pick n="1" label="button.save">form.settings > button.save</pinrail-pick> work, see ${recording}`;
    expect(feedbackMessage(text, batch, null)).toBe(
      `Make <pinrail-pick n="1" label="button.save" url="http://localhost:5173/settings?tab=plugins">form.settings > button.save</pinrail-pick> work, see ${recording}`,
    );
  });

  it("names the tab of a pick when the tab is shared", () => {
    const shared: Batched[] = [
      {
        number: 1,
        comment: "",
        pick: { ...button, tab_id: 42, page: { url: "http://localhost:5190/#styles", title: "Playground" } },
      },
    ];
    const text = 'Fix <pinrail-pick n="1" label="button.save">button.save</pinrail-pick>';
    expect(feedbackMessage(text, shared, null, new Set([42]))).toBe(
      'Fix <pinrail-pick n="1" label="button.save" tab="42" url="http://localhost:5190/#styles">button.save</pinrail-pick>',
    );
    expect(feedbackMessage(text, shared, null)).toBe(
      'Fix <pinrail-pick n="1" label="button.save" url="http://localhost:5190/#styles">button.save</pinrail-pick>',
    );
  });

  it("leaves out the screenshot line when there is none", () => {
    expect(feedbackMessage("", batch, null)).not.toContain(".png");
  });

  it("keeps to the core's limit, with the screenshot", () => {
    const long = feedbackMessage("x".repeat(5000), batch, "/data/sessions/ses_1/files/feedback.png");
    expect(long.length).toBeLessThanOrEqual(MESSAGE_MAX);
    expect(long).toMatch(/\nfeedback\.png$|\/feedback\.png$/);
  });
});

describe("inShot", () => {
  it("places a pick in the screenshot's pixels, less the scroll", () => {
    expect(inShot(button, 2)).toEqual({ x: 80, y: 400, width: 224, height: 62 });
  });

  it("does not place a pick inside a frame", () => {
    expect(inShot({ ...button, frame: { selector: "iframe", url: "http://x/" } }, 2)).toBeNull();
  });
});

describe("inViewport", () => {
  const viewport = { width: 1000, height: 800 };

  it("returns true for rectangles inside or partially overlapping the viewport", () => {
    expect(inViewport({ x: 10, y: 20, width: 100, height: 50 }, viewport)).toBe(true);
    expect(inViewport({ x: -20, y: 780, width: 100, height: 50 }, viewport)).toBe(true);
  });

  it("returns false for rectangles completely off screen or empty", () => {
    expect(inViewport({ x: 10, y: 800, width: 100, height: 50 }, viewport)).toBe(false);
    expect(inViewport({ x: 10, y: -50, width: 100, height: 50 }, viewport)).toBe(false);
    expect(inViewport({ x: 1000, y: 20, width: 100, height: 50 }, viewport)).toBe(false);
    expect(inViewport({ x: 10, y: 20, width: 0, height: 50 }, viewport)).toBe(false);
  });
});

describe("marksForPageShot", () => {
  const pageShot: PickPageShot = {
    dataUrl: "data:image/png;base64,",
    tabId: 10,
    url: "http://localhost:5173/settings?tab=plugins#top",
    scroll: { x: 0, y: 500 },
    viewport: { width: 1440, height: 900 },
    device_pixel_ratio: 2,
    at: 10_000,
  };

  it("projects only matching-tab, same-width, visible picks using the page shot's scroll", () => {
    const scrolledBatch: Batched[] = [
      // Pick 1: scrolled above the pageShot viewport (y = 300 - 500 = -200, height 31 -> off screen)
      { number: 1, comment: "", pick: { ...button, tab_id: 10 } },
      // Pick 2: visible in pageShot even though its own scroll was different
      {
        number: 2,
        comment: "",
        pick: { ...button, tab_id: 10, rect: { x: 40, y: 700, width: 120, height: 40 }, scroll: { x: 0, y: 300 } },
      },
      // Pick 3: from another tab — must be excluded
      {
        number: 3,
        comment: "",
        pick: { ...button, tab_id: 99, rect: { x: 40, y: 700, width: 120, height: 40 } },
      },
      // Pick 4: captured at a different viewport width (reflow) — must be excluded
      {
        number: 4,
        comment: "",
        pick: {
          ...button,
          tab_id: 10,
          viewport: { width: 858, height: 900 },
          rect: { x: 40, y: 700, width: 120, height: 40 },
        },
      },
      // Pick 5: in an iframe — must be excluded
      {
        number: 5,
        comment: "",
        pick: {
          ...button,
          tab_id: 10,
          rect: { x: 40, y: 700, width: 120, height: 40 },
          frame: { selector: "iframe", url: "http://x/" },
        },
      },
    ];
    expect(marksForPageShot(scrolledBatch, pageShot)).toEqual([
      { number: 2, kind: "element", rect: { x: 40, y: 200, width: 120, height: 40 } },
    ]);
  });
});

describe("canReusePageShot", () => {
  const pageShot: PickPageShot = {
    dataUrl: "data:image/png;base64,",
    tabId: 10,
    url: "http://localhost:5173/settings#a",
    scroll: { x: 0, y: 120 },
    viewport: { width: 1440, height: 900 },
    device_pixel_ratio: 2,
    at: 10_000,
  };
  const located: LocatedBatch = {
    tabId: 10,
    url: "http://localhost:5173/settings#b",
    scroll: { x: 0, y: 120 },
    viewport: { width: 1440, height: 900 },
    device_pixel_ratio: 2,
    picks: [],
  };

  it("reuses a fresh shot when tab, page, scroll, and viewport match", () => {
    expect(canReusePageShot(pageShot, located, 10_000 + REUSE_SHOT_MS)).toBe(true);
  });

  it("rejects stale, scrolled, resized, or other-tab shots", () => {
    expect(canReusePageShot(pageShot, located, 10_000 + REUSE_SHOT_MS + 1)).toBe(false);
    expect(canReusePageShot(pageShot, { ...located, scroll: { x: 0, y: 200 } }, 10_100)).toBe(false);
    expect(canReusePageShot(pageShot, { ...located, viewport: { width: 858, height: 900 } }, 10_100)).toBe(false);
    expect(canReusePageShot(pageShot, { ...located, tabId: 11 }, 10_100)).toBe(false);
    expect(canReusePageShot(pageShot, { ...located, url: "http://localhost:5173/other" }, 10_100)).toBe(false);
  });
});
