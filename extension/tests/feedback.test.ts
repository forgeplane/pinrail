import { describe, expect, it } from "vitest";
import { MESSAGE_MAX, feedbackMessage, inShot } from "../src/panel/feedback";
import type { Batched } from "../src/shared/messages";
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
  it("is the text with its picks, then the page, the screenshot and where the details are", () => {
    const text = 'Make <pinrail-pick n="1" label="button.save">form.settings > button.save</pinrail-pick> shorter.';
    expect(feedbackMessage(text, batch, "/data/sessions/ses_1/files/feedback.png")).toBe(
      [
        text,
        "",
        'Picked on "Settings" (http://localhost:5173/settings?tab=plugins, 1440×900). The tab is not shared, so only the picks describe it.',
        "/data/sessions/ses_1/files/feedback.png",
        "Details and per-element screenshots: pinrail browser picks",
      ].join("\n"),
    );
  });

  it("keeps hash fragments and omits the unshared warning when the tab is shared", () => {
    const hashed: Batched[] = [
      {
        number: 1,
        comment: "",
        pick: {
          ...button,
          tab_id: 42,
          page: { url: "http://localhost:5190/#styles", title: "Pinrail extension playground" },
        },
      },
    ];
    expect(feedbackMessage("Fix spacing", hashed, null, new Set([42]))).toBe(
      [
        "Fix spacing",
        "",
        'Picked on "Pinrail extension playground" (http://localhost:5190/#styles, 1440×900).',
        "Details and per-element screenshots: pinrail browser picks",
      ].join("\n"),
    );
  });

  it("handles untitled pages and picks from multiple tabs", () => {
    const multi: Batched[] = [
      {
        number: 1,
        comment: "",
        pick: { ...button, tab_id: 10, page: { url: "http://localhost:5190/#one", title: "" } },
      },
      {
        number: 2,
        comment: "",
        pick: { ...region, tab_id: 11, page: { url: "http://localhost:5190/#two", title: "Second" } },
      },
    ];
    expect(feedbackMessage("Compare", multi, null, new Set([10]))).toBe(
      [
        "Compare",
        "",
        "Picked on http://localhost:5190/#one (1440×900).",
        'Picked on "Second" (http://localhost:5190/#two, 1440×900). The tab is not shared, so only the picks describe it.',
        "Details and per-element screenshots: pinrail browser picks",
      ].join("\n"),
    );
  });

  it("leaves out the screenshot line when there is none", () => {
    expect(feedbackMessage("", batch, null)).not.toContain(".png");
  });

  it("keeps to the core's limit", () => {
    expect(feedbackMessage("x".repeat(5000), batch, null).length).toBeLessThanOrEqual(MESSAGE_MAX);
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
