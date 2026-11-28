import { describe, expect, test } from "vitest";
import { pickTag, splitPicks } from "./picks";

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
