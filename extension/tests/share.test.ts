import { describe, expect, it } from "vitest";
import {
  throttleText,
  ACTIVITY_KEPT,
  levelOf,
  looksLikeProduction,
  otherSessions,
  redacts,
  sessionOf,
  sessionToFollow,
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

describe("sessionToFollow", () => {
  const share = (sessions: { id: string; sharedAt?: number }[]): Share => ({
    tabId: 7,
    sessions: sessions.map((s) => ({ agent: "claude-code", name: s.id, redact: true, ...s })),
    origin: "http://localhost:5173",
    url: "http://localhost:5173/",
    title: "Shop",
    state: "shared",
    sharedAt: 1,
  });
  const open = { agent: "claude-code", id: "a" };

  it("keeps the open session when the tab is shared with it", () => {
    expect(
      sessionToFollow(
        share([
          { id: "b", sharedAt: 9 },
          { id: "a", sharedAt: 1 },
        ]),
        open,
      ),
    ).toBeNull();
  });

  it("follows the session the tab was shared with last", () => {
    expect(
      sessionToFollow(
        share([
          { id: "b", sharedAt: 5 },
          { id: "c", sharedAt: 9 },
          { id: "d", sharedAt: 2 },
        ]),
        open,
      ),
    ).toEqual({ agent: "claude-code", id: "c" });
  });

  it("stays for a tab shared with no session", () => {
    expect(sessionToFollow(undefined, open)).toBeNull();
  });
});

describe("looksLikeProduction", () => {
  it("takes a public site without a development word for production", () => {
    expect(looksLikeProduction("https://shop.example.com")).toBe(true);
    expect(looksLikeProduction("https://gitlab.company.ag")).toBe(true);
    // a word that only contains one of the development words
    expect(looksLikeProduction("https://contest.example.com")).toBe(true);
  });

  it("does not take this computer, the local network or a development site for production", () => {
    for (const origin of [
      "http://localhost:3000",
      "http://app.localhost",
      "http://127.0.0.1:5173",
      "http://192.168.1.20",
      "http://10.0.0.4:8080",
      "http://shop.local",
      "https://staging.shop.com",
      "https://shop-dev.example.com",
      "https://dev2.example.com",
      "https://qa.example.com",
      "https://preview-41.example.com",
    ])
      expect(looksLikeProduction(origin), origin).toBe(false);
  });
});

describe("levelOf", () => {
  it("names a session's options by the way they share the tab", () => {
    expect(levelOf({})).toBe("read");
    expect(levelOf({ actions: true })).toBe("actions");
    expect(levelOf({ actions: true, full: true })).toBe("full");
  });
});

describe("throttleText", () => {
  it("names the network and how much slower the CPU runs", () => {
    expect(throttleText({ network: "slow-4g", cpu: 4 })).toBe("Slow 4G · CPU 4× slower");
    expect(throttleText({ network: "offline" })).toBe("Offline");
    expect(throttleText({ cpu: 2 })).toBe("CPU 2× slower");
  });
});
