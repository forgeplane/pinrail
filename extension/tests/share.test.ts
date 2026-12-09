import { describe, expect, it } from "vitest";
import {
  ACTIVITY_KEPT,
  otherSessions,
  redacts,
  sessionOf,
  wantedMode,
  withActivity,
  type Activity,
  type Share,
} from "../src/shared/share";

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

describe("a tab shared with several sessions", () => {
  const share = (...sessions: Partial<Share["sessions"][number]>[]): Share => ({
    tabId: 7,
    sessions: sessions.map((s, n) => ({
      agent: "claude-code",
      id: `ses_${n + 1}`,
      name: `Session ${n + 1}`,
      redact: true,
      ...s,
    })),
    origin: "http://localhost:5173",
    url: "http://localhost:5173/",
    title: "Shop",
    state: "shared",
    sharedAt: 0,
  });
  const first = { agent: "claude-code", id: "ses_1" };

  it("finds the entry of a session, and the other sessions", () => {
    const two = share({}, {});
    expect(sessionOf(two, first)?.name).toBe("Session 1");
    expect(sessionOf(two, { agent: "codex", id: "ses_1" })).toBeUndefined();
    expect(otherSessions(two, first).map((s) => s.id)).toEqual(["ses_2"]);
    expect(otherSessions(undefined, first)).toEqual([]);
  });

  it("hides headers in the browser only while every session hides them", () => {
    expect(redacts(share({}, {}))).toBe(true);
    expect(redacts(share({}, { redact: false }))).toBe(false);
  });

  it("is captured in full while any session asks for it", () => {
    expect(wantedMode(share({}, {}))).toBe("light");
    expect(wantedMode(share({}, { full: true }))).toBe("full");
    expect(wantedMode(share({ full: false }))).toBe("light");
  });
});
