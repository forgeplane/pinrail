// An open session thread kept current by live notices, against the fake
// core: what the notices change, and how much it reads again for them.
import { afterEach, expect, test, vi } from "vitest";
import type { Notice, Review, SessionStatus, SessionTurn } from "../../api/types";
import { core } from "../../testing/core";
import { session } from "../../testing/items";
import { cleanup, render } from "../../testing/render";
import { useSessionThread } from "./useSessionThread";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const named = { agent: "claude-code", id: "s-1" };
const at = (s: number) => `2026-12-01T10:00:${String(s).padStart(2, "0")}Z`;
const status = (id: number, text: string, kind: SessionStatus["kind"] = "step"): SessionStatus => ({
  id,
  text,
  kind,
  at: at(id),
});
const turn = (n: number, ended: boolean): SessionTurn =>
  ({
    turn: n,
    agent_turn: null,
    started_at: at(n * 10),
    ended_at: ended ? at(n * 10 + 5) : null,
    end_kind: ended ? "done" : null,
    prompt: `Prompt ${n}`,
    prompt_cut: false,
    reply: ended ? `Reply ${n}` : null,
    reply_cut: false,
  }) as SessionTurn;
const review = (id: string, state = "pending") =>
  ({
    id,
    kind: "review",
    title: id,
    state,
    requested_by: "claude-code",
    session: "s-1",
    revises: null,
  }) as unknown as Review;
const item = { id: "w_1", key: "PIN-1", title: "Fix it" };
const comment = (id: string, s: number) => ({
  id,
  body: `Comment ${id}`,
  author: "claude-code",
  session: "s-1",
  created_at: at(s),
  edited_at: null,
  files: [],
  item,
});
const message = (id: number, state: string) => ({
  id,
  text: "Also the docs",
  sent_by: "person",
  sent_at: at(30),
  delivered_at: state === "delivered" ? at(31) : null,
  state,
  route: "type",
});

/** A thread as the core keeps it, which the notices below change. */
function thread() {
  return {
    session: session({ id: "s-1" }),
    items: [review("r_1")],
    statuses: [status(1, "Fix the login", "start")],
    messages: [] as ReturnType<typeof message>[],
    comments: [comment("c1", 5)],
    item_events: [
      { type: "event", id: 1, kind: "claimed", actor: "claude-code", session: "s-1", at: at(4), attrs: null, item },
    ],
    turns: [turn(1, true)],
  };
}

const notice = (kind: string, extra: Partial<Notice>): Notice =>
  ({ event_id: 1, kind, at: null, actor: null, subject: null, review_id: null, review: null, ...extra }) as Notice;
const about = (fields: object) => ({ ...named, ...fields }) as unknown as Notice["session"];

test("a burst of notices reads only what changed, and leaves the thread as the core has it", async () => {
  const kept = thread();
  core.answer("session", () => kept);
  core.answer("items", { items: [] });
  let shown: ReturnType<typeof useSessionThread> | null = null;
  function Probe() {
    shown = useSessionThread(named, undefined);
    return null;
  }
  await render(<Probe />);
  await expect.poll(() => shown?.loaded).toBe(true);
  // and again once the event stream opens
  await expect.poll(() => core.calls("session")).toHaveLength(2);
  await new Promise((r) => setTimeout(r, 50));

  // a turn: the agent works, reports, comments, asks, is sent a message,
  // writes a note, finishes and is seen, and a review is decided
  const changes: [() => void, Notice][] = [
    [
      () => (kept.session = { ...kept.session, presence: { state: "working", attention: "working" } as never }),
      notice("session_presence", { session: about({ presence: { state: "working", attention: "working" } }) }),
    ],
    [() => kept.turns.push(turn(2, false)), notice("session_turn", { session: about({ turn: 2, end_kind: null }) })],
    [
      () => kept.statuses.push(status(2, "Read the code")),
      notice("session_status", { session: about({ status: status(2, "Read the code") }) }),
    ],
    [
      () => kept.comments.push(comment("c2", 40)),
      notice("item_changed", { item: { ...item, agent: "claude-code", session: "s-1" } }),
    ],
    [() => kept.items.push(review("r_2")), notice("created", { review_id: "r_2", review: review("r_2") })],
    [
      () => kept.messages.push(message(1, "queued")),
      notice("session_message_sent", { session: about({ message: message(1, "queued") }) }),
    ],
    [
      () => (kept.messages[0] = message(1, "delivered")),
      notice("session_message_state", { session: about({ message: message(1, "delivered") }) }),
    ],
    [
      () => kept.statuses.push(status(3, "Found the cause", "note")),
      notice("session_status", { session: about({ status: { ...status(3, "", "note") } }) }),
    ],
    [() => (kept.turns[1] = turn(2, true)), notice("session_turn", { session: about({ turn: 2, end_kind: "done" }) })],
    [
      () => (kept.session = { ...kept.session, presence: { state: "idle", attention: "finished" } as never }),
      notice("session_presence", { session: about({ presence: { state: "idle", attention: "finished" } }) }),
    ],
    [() => (kept.items[0] = review("r_1", "decided")), notice("decided", { review_id: "r_1" })],
  ];
  for (const [apply, sent] of changes) {
    apply();
    core.notice(sent);
  }

  const whole = () => ({
    session: shown!.session,
    items: shown!.items,
    statuses: shown!.statuses,
    messages: shown!.messages,
    comments: shown!.comments,
    item_events: shown!.itemEvents,
    turns: shown!.turns,
  });
  await expect.poll(whole).toEqual(kept);
  // the notices read parts of the thread, never all of it
  expect(core.calls("session")).toHaveLength(2);
  expect(core.calls("sessionParts").length).toBeLessThan(changes.length);
});
