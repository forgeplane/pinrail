import type { Review, Session, SessionMessage, SessionStatus } from "@pinrail/client";
import { describe, expect, it } from "vitest";
import {
  groupSessions,
  messageState,
  needingYou,
  sessionLine,
  sessionName,
  splitFeedback,
  thread,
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

  it("says what the session does and in which repository", () => {
    const status = { id: 1, text: "Running the tests", kind: "step", at: "" } as SessionStatus;
    expect(sessionLine(session({ status }))).toBe("Running the tests · pinrail");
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
});

describe("splitFeedback", () => {
  it("parts a message with picks into what the person wrote and the details under it", () => {
    const said =
      'Make <pinrail-pick n="1" label="figure">figure.illo</pinrail-pick> and <pinrail-pick n="2" label="h1.title">h1.title</pinrail-pick> line up';
    const details =
      "Feedback on http://localhost:5173/shop (1280×800).\nDetails and per-element screenshots: pinrail browser picks";
    expect(splitFeedback(`${said}\n\n${details}`)).toEqual({
      said,
      feedback: { summary: "Feedback on /shop · 2 picks", body: details },
    });
  });

  it("leaves a message without picks as it is", () => {
    expect(splitFeedback("Make the header sticky")).toEqual({ said: "Make the header sticky", feedback: null });
  });
});
