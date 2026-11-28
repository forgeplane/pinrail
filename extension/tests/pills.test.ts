import { describe, expect, it } from "vitest";
import { pickLabel, pickRef } from "../src/panel/pills";
import type { ElementPick, RegionPick } from "../src/shared/pick";

const element = (over: Partial<ElementPick>) =>
  ({ kind: "element", tag: "a", id: null, classes: [], text: "", selector: "a", ...over }) as ElementPick;

describe("pickLabel", () => {
  it("is the tag with its id, or else its first class", () => {
    expect(pickLabel(element({ tag: "button", id: "save", classes: ["primary"] }))).toBe("button#save");
    expect(pickLabel(element({ tag: "h1", classes: ["title", "big"] }))).toBe("h1.title");
  });

  it("leaves out a generated id or class, as the selector does", () => {
    expect(pickLabel(element({ tag: "button", id: ":r1:", classes: ["css-1x2y3z", "save"] }))).toBe("button.save");
  });

  it("is the tag and a few words of the text when there is neither", () => {
    expect(pickLabel(element({ text: "  Pricing and   plans for teams " }))).toBe('a "Pricing and plans"');
    expect(pickLabel(element({ tag: "figure" }))).toBe("<figure>");
  });

  it("is cut to a short label", () => {
    expect(pickLabel(element({ tag: "div", classes: ["a-very-long-class-name-for-a-card"] }))).toBe(
      "div.a-very-long-class-n…",
    );
  });
});

describe("pickRef", () => {
  it("names a region by its size and place on the page, and leaves its elements to the CLI", () => {
    const region = {
      kind: "region",
      rect: { x: 183, y: 80, width: 416.4, height: 181 },
      scroll: { x: 0, y: 1300 },
      elements: [{ selector: "li:nth-of-type(2) > details > summary > svg.caret", tag: "svg", id: null, classes: [] }],
    } as unknown as RegionPick;
    expect(pickRef(3, region)).toEqual({ number: 3, label: "region", selector: "Region 416×181 at (183, 1380)" });
  });
});
