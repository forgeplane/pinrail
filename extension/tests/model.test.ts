import type { Review, Session, SessionMessage } from "@pinrail/client";
import { describe, expect, it } from "vitest";
import {
  groupSessions,
  messageState,
  needingYou,
  sessionAge,
  sessionName,
  sessionTitle,
  sessionWhere,
  thread,
  withoutFilePaths,
} from "../src/panel/model";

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

describe("thread", () => {
  it("puts prompts, replies, statuses, messages and reviews in time order", () => {
    const entries = thread({
      turns: [
        {
          turn: 1,
          agent_turn: null,
          started_at: "2026-11-28T10:00:00Z",
          ended_at: "2026-11-28T10:05:00Z",
          end_kind: "done",
          prompt: "Fix the header",
          prompt_cut: false,
          reply: "Fixed it.",
          reply_cut: false,
        },
      ],
      statuses: [{ id: 1, text: "Editing Header.tsx", kind: "step", at: "2026-11-28T10:01:00Z" }],
      messages: [
        { id: 1, text: "Also the footer", sent_by: "person", sent_at: "2026-11-28T10:06:00Z" } as SessionMessage,
      ],
      items: [{ id: "r_1", kind: "question", title: "Which colour?", created_at: "2026-11-28T10:02:00Z" } as Review],
    });
    expect(entries.map((e) => e.kind)).toEqual(["prompt", "status", "review", "reply", "message"]);
  });

  it("says where a message stands", () => {
    const message = { id: 1, text: "", sent_by: "", sent_at: "", delivered_at: null } as SessionMessage;
    expect(messageState({ ...message, state: "delivered" })).toBe("Delivered");
    expect(messageState({ ...message, state: "queued", route: "queue" })).toBe("Waiting for the agent's next status");
    expect(messageState({ ...message, state: "queued", route: "type" })).toBe("Waiting to be typed");
  });

  it("hides a turn prompt when it duplicates a typed Pinrail message", () => {
    const entries = thread({
      turns: [
        {
          turn: 1,
          agent_turn: null,
          started_at: "2026-12-09T19:38:55Z",
          ended_at: "2026-12-09T19:39:00Z",
          end_kind: "done",
          prompt:
            '<pinrail>\nEach <pinrail-pick>...\n</pinrail>\n\n<pinrail-pick n="1" label="span.label">span.label</pinrail-pick> test\n\n/Users/me/sessions/ag/ses_1/files/feedback-1.png',
          prompt_cut: false,
          reply: "Got it.",
          reply_cut: false,
        },
        {
          turn: 2,
          agent_turn: null,
          started_at: "2026-12-09T19:40:00Z",
          ended_at: null,
          end_kind: null,
          prompt: "Typed directly in terminal",
          prompt_cut: false,
          reply: null,
          reply_cut: false,
        },
      ],
      statuses: [],
      messages: [
        {
          id: 1,
          text: '<pinrail-pick n="1" label="span.label">span.label</pinrail-pick> test\n\n/Users/me/sessions/ag/ses_1/files/feedback-1.png',
          sent_by: "person",
          sent_at: "2026-12-09T19:38:54Z",
          delivered_at: "2026-12-09T19:38:55Z",
          state: "delivered",
          route: "type",
        } as SessionMessage,
      ],
      items: [],
    });
    expect(entries.map((e) => e.kind)).toEqual(["message", "reply", "prompt"]);
  });
});

describe("withoutFilePaths", () => {
  it("leaves out the Pinrail note and session screenshot paths, keeping picks and prose", () => {
    const text = [
      "<pinrail>",
      "Each <pinrail-pick> in this message is an element the person picked in the browser.",
      "</pinrail>",
      "",
      '<pinrail-pick n="1" label="span.label" tab="42" url="http://localhost:4870/">div.tile > span.label</pinrail-pick> Fix this',
      "",
      "/Users/you/.local/share/pinrail/sessions/claude-code/ses_1/files/feedback-1.png",
      "'/Users/you/.local/share/pinrail/sessions/claude-code/ses_1/files/feedback-2.png'",
    ].join("\n");
    expect(withoutFilePaths(text)).toBe(
      '<pinrail-pick n="1" label="span.label" tab="42" url="http://localhost:4870/">div.tile > span.label</pinrail-pick> Fix this',
    );
    expect(withoutFilePaths("See /tmp/a.png")).toBe("See /tmp/a.png");
  });
});
