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
  it("names the page, each pick with its number, comment and component, and the screenshot", () => {
    expect(feedbackMessage("Please fix these.", batch, "/data/sessions/ses_1/files/feedback.png")).toBe(
      [
        "Please fix these.",
        "",
        "Feedback on http://localhost:5173/settings?tab=plugins (1440×900):",
        "",
        "1. form.settings > div.actions > button.save",
        '   <button class="save"> "Save changes", SaveButton (/src/settings/SaveButton.tsx:12)',
        "   It wraps onto two lines.",
        "3. Region (820, 140, 310×48), around input.search, div.filters",
        "   More space here.",
        "",
        "/data/sessions/ses_1/files/feedback.png",
        "Details and per-element screenshots: pinrail browser picks",
      ].join("\n"),
    );
  });

  it("leaves out the screenshot line when there is none", () => {
    expect(feedbackMessage("", batch, null)).not.toContain(".png");
  });

  it("keeps to the core's limit, details first to go", () => {
    const long = Array.from({ length: 12 }, (_, i) => ({
      number: i + 1,
      comment: "x".repeat(300),
      pick: button,
    }));
    const message = feedbackMessage("", long, null);
    expect(message.length).toBeLessThanOrEqual(MESSAGE_MAX);
    expect(message).not.toContain("SaveButton");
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
