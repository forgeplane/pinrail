import { describe, expect, test } from "vitest";
import { pickTag, recordingTag, splitPicks } from "./picks";

describe("pickTag", () => {
  test("writes the selector as the body, readable as it is", () => {
    expect(pickTag({ number: 1, label: "figure", selector: "main > section.hero > figure.illo" })).toBe(
      '<pinrail-pick n="1" label="figure">main > section.hero > figure.illo</pinrail-pick>',
    );
  });

  test("escapes what would end the tag or its attribute", () => {
    expect(pickTag({ number: 2, label: 'a "Pricing"', selector: 'a[data-x="<b>"] & b' })).toBe(
      '<pinrail-pick n="2" label="a &quot;Pricing&quot;">a[data-x="&lt;b>"] &amp; b</pinrail-pick>',
    );
  });
});

describe("splitPicks", () => {
  test("splits a message into its text and its picks", () => {
    const text = `Make ${pickTag({ number: 1, label: "figure", selector: "figure.illo" })} smaller, and ${pickTag({ number: 2, label: 'a "Pricing"', selector: 'a[href="/p"] & b' })}.`;
    expect(splitPicks(text)).toEqual([
      "Make ",
      { number: 1, label: "figure", selector: "figure.illo" },
      " smaller, and ",
      { number: 2, label: 'a "Pricing"', selector: 'a[href="/p"] & b' },
      ".",
    ]);
  });

  test("leaves a message without picks, or a tag it does not know, as text", () => {
    expect(splitPicks("No picks here")).toEqual(["No picks here"]);
    expect(splitPicks('<pinrail-pick n="x">h1</pinrail-pick>')).toEqual(['<pinrail-pick n="x">h1</pinrail-pick>']);
  });
});

describe("the page of a pick", () => {
  test("is written as attributes and read back", () => {
    const ref = { number: 2, label: "li", selector: "ul > li", url: 'http://localhost:4321/?q="a"', tab: 12 };
    const tag = pickTag(ref);
    expect(tag).toBe(
      '<pinrail-pick n="2" label="li" tab="12" url="http://localhost:4321/?q=&quot;a&quot;">ul > li</pinrail-pick>',
    );
    expect(splitPicks(`See ${tag}`)).toEqual(["See ", ref]);
  });
});

describe("recordings in a message", () => {
  test("are split out as pills beside the picks, and read back as written", () => {
    const recording = { number: 2, label: "12 steps · 40 s", url: "http://localhost:5173/?a=1&b=2", tab: 7 };
    const pick = { number: 1, label: "button", selector: "button.save" };
    const text = `Fix ${recordingTag(recording)} after ${pickTag(pick)} please`;
    expect(text).toContain("pinrail browser recording 2");
    expect(splitPicks(text)).toEqual([
      "Fix ",
      { ...recording, recording: true, selector: "pinrail browser recording 2" },
      " after ",
      pick,
      " please",
    ]);
  });
});
