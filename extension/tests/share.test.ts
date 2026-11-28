import { describe, expect, it } from "vitest";
import { ACTIVITY_KEPT, sharedMessage, withActivity, type Activity } from "../src/shared/share";

describe("withActivity", () => {
  it("counts a command that repeats, and adds one that differs", () => {
    let list: Activity[] = [];
    list = withActivity(list, { at: 1, command: "console", detail: "--level error" });
    list = withActivity(list, { at: 2, command: "console", detail: "--level error" });
    list = withActivity(list, { at: 3, command: "console", detail: "" });
    list = withActivity(list, { at: 4, command: "dom", detail: ".gone", error: "No element matches .gone." });
    expect(list).toEqual([
      { at: 2, command: "console", detail: "--level error", count: 2 },
      { at: 3, command: "console", detail: "", count: 1 },
      { at: 4, command: "dom", detail: ".gone", error: "No element matches .gone.", count: 1 },
    ]);
  });

  it("keeps the latest entries", () => {
    let list: Activity[] = [];
    for (let i = 0; i < ACTIVITY_KEPT + 5; i++)
      list = withActivity(list, { at: i, command: "dom", detail: `#row-${i}` });
    expect(list).toHaveLength(ACTIVITY_KEPT);
    expect(list[0].detail).toBe("#row-5");
  });
});

describe("sharedMessage", () => {
  it("names the site and the command to start from", () => {
    expect(sharedMessage("http://localhost:5173")).toBe(
      "The tab http://localhost:5173 is shared with you. Run `pinrail browser --help`.",
    );
  });
});
