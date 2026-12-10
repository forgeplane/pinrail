import { describe, expect, it } from "vitest";
import { activityRow, activitySummary, resultSize } from "../src/shared/activityRows";
import type { Activity } from "../src/shared/share";

const entry = (over: Partial<Activity>): Activity => ({ at: 1, command: "dom", detail: "", count: 1, ...over });

describe("activitySummary", () => {
  it("counts scripts and actions apart from reads, and refusals apart from both", () => {
    expect(
      activitySummary([
        entry({ command: "dom", count: 2 }),
        entry({ command: "eval", detail: "--expression 1" }),
        entry({
          command: "eval",
          detail: "--expression 1",
          error: "Refused: actions are not allowed on this tab",
          refused: true,
        }),
        entry({ command: "click", label: "Clicked button.save", count: 3 }),
      ]),
    ).toEqual([
      { text: "Ran 1 script" },
      { text: "3 actions" },
      { text: "read 2×" },
      { text: "1 refused", warn: true },
    ]);
  });

  it("starts with what there is, and counts failures", () => {
    expect(activitySummary([entry({ command: "console", count: 3 })])).toEqual([{ text: "Read 3×" }]);
    expect(activitySummary([entry({ command: "dom", error: "No element matches .gone." })])).toEqual([
      { text: "1 failed", warn: true },
    ]);
  });
});

describe("activityRow", () => {
  it("shows the title, with the command under it, without options at their defaults", () => {
    expect(
      activityRow(entry({ title: "Read the list's markup", detail: "ul.issuable-list --depth 4 --html" })),
    ).toMatchObject({ kind: "read", title: "Read the list's markup", command: "dom ul.issuable-list --html" });
  });

  it("names a script by its title or its first line, and its length", () => {
    const script = "const rows = [...document.querySelectorAll('li')];\nreturn rows.length;";
    expect(
      activityRow(entry({ command: "eval", detail: `--expression ${script}`, title: "Count the rows" })),
    ).toMatchObject({
      kind: "action",
      title: "Count the rows",
      command: "eval · 2 lines",
    });
    expect(activityRow(entry({ command: "eval", detail: `--expression ${script}` }))).toMatchObject({
      title: "const rows = [...document.querySelectorAll('li')];",
      command: "eval · 2 lines",
    });
  });

  it("shows a command without a title as the command alone", () => {
    expect(activityRow(entry({ detail: "ul.issuable-list" }))).toMatchObject({
      title: "dom ul.issuable-list",
      command: null,
    });
  });

  it("marks a refusal and a failure with why", () => {
    expect(
      activityRow(entry({ command: "eval", refused: true, error: "Refused: actions are not allowed on this tab" })),
    ).toMatchObject({ kind: "refused", why: "Refused: actions are not allowed on this tab" });
    expect(activityRow(entry({ error: "No element matches .gone." }))).toMatchObject({
      kind: "failed",
      why: "No element matches .gone.",
    });
  });

  it("says how big the result was and how long it took", () => {
    expect(activityRow(entry({ size: "9 items", ms: 120 })).meta).toBe("9 items · 120 ms");
    expect(activityRow(entry({ ms: 2400 })).meta).toBe("2.4 s");
  });
});

describe("resultSize", () => {
  it("counts a list's items, measures text, and gives a screenshot's size", () => {
    expect(resultSize("eval", { value: [1, 2, 3] })).toBe("3 items");
    expect(resultSize("eval", { value: [1] })).toBe("1 item");
    expect(resultSize("dom", { html: "x".repeat(4300) })).toBe("4.2 KB");
    expect(resultSize("screenshot", { width: 800, height: 600 })).toBe("800 × 600");
    expect(resultSize("click", { clicked: true })).toBeUndefined();
  });
});
