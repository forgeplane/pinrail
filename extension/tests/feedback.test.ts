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
