import { describe, expect, it } from "vitest";
import {
  activityRow,
  activitySummary,
  keptResult,
  RESULT_BYTES,
  resultPreview,
  RESULTS_KEPT,
  resultSize,
  withResult,
  type Results,
} from "../src/shared/activityRows";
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
    expect(resultSize("a11y", { problems: [{ rule: "label" }], to_check: [] })).toBe("1 problem");
    expect(resultSize("click", { clicked: true })).toBeUndefined();
    // an action's answer names the element, which is no result to measure
    expect(resultSize("hover", { selector: "#menu", text: "Menu" })).toBeUndefined();
  });
});

describe("keptResult", () => {
  it("keeps a script's value as JSON, its error as text, and cuts it at 64 KB", () => {
    expect(keptResult({ type: "object", value: [{ a: 1 }] })).toEqual({ text: '[{"a":1}]', cut: false });
    expect(keptResult({ threw: "ReferenceError: missing is not defined" })).toEqual({
      text: "ReferenceError: missing is not defined",
      cut: false,
      threw: true,
    });
    const long = keptResult({ type: "string", value: "x".repeat(RESULT_BYTES + 10) });
    expect(long.cut).toBe(true);
    expect(long.text).toHaveLength(RESULT_BYTES);
  });
});

describe("withResult", () => {
  it("keeps the newest results only", () => {
    let results: Results = {};
    for (let i = 0; i < RESULTS_KEPT + 2; i++) results = withResult(results, `r${i}`, { text: String(i), cut: false });
    expect(Object.keys(results)).toHaveLength(RESULTS_KEPT);
    expect(results.r0).toBeUndefined();
    expect(results[`r${RESULTS_KEPT + 1}`]).toEqual({ text: String(RESULTS_KEPT + 1), cut: false });
  });
});

describe("resultPreview", () => {
  it("shows the start of a result on one line", () => {
    expect(resultPreview({ text: '["a","b"]', cut: false })).toBe('["a","b"]');
    expect(resultPreview({ text: "y".repeat(500), cut: false })).toBe(`${"y".repeat(200)}…`);
  });
});

describe("a script's row", () => {
  it("takes the script from the entry, without the other options", () => {
    expect(
      activityRow(entry({ command: "eval", detail: "--expression a\nb --full", script: "a\nb", title: "Count" })),
    ).toMatchObject({ command: "eval · 2 lines", script: "a\nb" });
  });
});
