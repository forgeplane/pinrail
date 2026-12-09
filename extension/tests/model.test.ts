import type { Session } from "@pinrail/client";
import { describe, expect, it } from "vitest";
import { groupSessions, needingYou, sessionAge, sessionName, sessionTitle, sessionWhere } from "../src/panel/model";

const session = (over: Partial<Session>): Session =>
  ({
    agent: "claude-code",
    id: "ses_1",
    agent_session: null,
    repo: "forgeplane/pinrail",
    ref: null,
    folder: null,
    status: null,
    title: null,
    first_at: "2026-11-28T10:00:00Z",
    last_at: "2026-11-28T10:00:00Z",
    total: { questions: 0, reviews: 0 },
    waiting: { questions: 0, reviews: 0 },
    ...over,
  }) as Session;

describe("groupSessions", () => {
  it("groups by attention in the app's order, newest first, without empty groups", () => {
    const groups = groupSessions([
      session({ id: "a", attention: "idle", last_at: "2026-11-28T10:00:00Z" }),
      session({ id: "b", attention: "needs_you" }),
      session({ id: "c", attention: "idle", last_at: "2026-11-28T11:00:00Z" }),
      session({ id: "d" }),
    ]);
    expect(groups.map((g) => [g.label, g.sessions.map((s) => s.id)])).toEqual([
      ["Needs you", ["b"]],
      ["Idle", ["c", "a", "d"]],
    ]);
  });
});

describe("names", () => {
  it("prefers the person's name, then the generated one, then the stage", () => {
    expect(sessionName(session({ name: "Mine", generated_name: "Happy Hydrogen" }))).toBe("Mine");
    expect(sessionName(session({ generated_name: "Happy Hydrogen", title: "Fix" }))).toBe("Happy Hydrogen");
    expect(sessionName(session({ title: "Fix the build" }))).toBe("Fix the build");
  });

  it("lists a session by its stage, or by its name when it has none", () => {
    expect(sessionTitle(session({ title: "Fix the build", generated_name: "Happy Hydrogen" }))).toBe("Fix the build");
    expect(sessionTitle(session({ generated_name: "Happy Hydrogen" }))).toBe("Happy Hydrogen");
  });

  it("says where a session works: its repository, or its folder, and its branch", () => {
    expect(sessionWhere(session({ folder: "/Users/me/code/shop", ref: "video" }))).toEqual({
      place: "forgeplane/pinrail",
      branch: "video",
    });
    expect(sessionWhere(session({ repo: null, folder: "/Users/me/code/scratch/", ref: null }))).toEqual({
      place: "scratch",
      branch: null,
    });
  });

  it("says how long ago a session last did something", () => {
    const at = Date.parse("2026-12-09T12:00:00Z");
    const age = (minutes: number) =>
      sessionAge(session({ last_at: new Date(at - minutes * 60_000).toISOString() }), at);
    expect([age(0), age(5), age(130), age(3 * 24 * 60)]).toEqual(["now", "5 min", "2 h", "3 d"]);
  });

  it("counts the sessions that need the person", () => {
    expect(needingYou([session({ attention: "needs_you" }), session({ attention: "working" })])).toBe(1);
  });
});
