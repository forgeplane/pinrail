import type { Session } from "@pinrail/client";
import { describe, expect, it } from "vitest";
import { groupSessions, needingYou, sessionTip, sessionWhere } from "../src/panel/model";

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

  it("lists the pinned sessions first, in the order they were pinned, and leaves out an archived one", () => {
    const groups = groupSessions([
      session({ id: "a", attention: "idle" }),
      session({ id: "b", attention: "needs_you", pinned_at: "2026-11-28T12:00:00Z" }),
      session({ id: "c", attention: "working", pinned_at: "2026-11-28T09:00:00Z" }),
      session({ id: "d", attention: "idle", pinned_at: "2026-11-28T08:00:00Z", archived_at: "2026-11-28T13:00:00Z" }),
    ]);
    expect(groups.map((g) => [g.label, g.sessions.map((s) => s.id)])).toEqual([
      ["Pinned", ["c", "b"]],
      ["Idle", ["a", "d"]],
    ]);
  });
});

describe("names", () => {
  it("shows a session's label in full in its tooltip, with its stage and generated name beside another name", () => {
    expect(sessionTip(session({ name: "Mine", title: "Fix the build", generated_name: "Happy Hydrogen" }))).toBe(
      "Mine · Fix the build · Happy Hydrogen",
    );
    expect(sessionTip(session({ title: "Fix the build", generated_name: "Happy Hydrogen" }))).toBe(
      "Fix the build · Happy Hydrogen",
    );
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

  it("counts the sessions that need the person", () => {
    expect(needingYou([session({ attention: "needs_you" }), session({ attention: "working" })])).toBe(1);
  });
});
