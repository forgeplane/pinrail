import { describe, expect, test } from "vitest";
import type { Notice, Review, SessionComment, SessionItemEvent, SessionMessage, SessionTurn } from "../../api/types";
import {
  applyMessages,
  ask,
  change,
  commentOrder,
  eventOrder,
  merge,
  mergeOfItems,
  mergeReviews,
  mergeTurns,
  SESSION,
  WHOLE,
} from "./threadParts";

const turn = (n: number, reply: string | null = null) => ({ turn: n, reply }) as SessionTurn;
const comment = (id: string, key: string, at: string) =>
  ({ id, created_at: at, item: { id: `w_${key}`, key, title: key } }) as SessionComment;
const event = (id: number, key: string) => ({ id, item: { id: `w_${key}`, key, title: key } }) as SessionItemEvent;
const review = (id: string, title = id) => ({ id, title }) as Review;
const message = (id: number, state = "queued") => ({ id, state }) as SessionMessage;
const notice = (kind: string, extra: Partial<Notice> = {}): Notice => ({
  event_id: 1,
  kind,
  at: null,
  actor: null,
  subject: null,
  review_id: null,
  review: null,
  ...extra,
});
const about = (fields: object) => ({ agent: "claude-code", id: "s-1", ...fields }) as unknown as Notice["session"];

describe("merge", () => {
  test("reads what both loads read, and the whole thread when either does", () => {
    const one = merge(
      { ...SESSION, turnsFrom: 4, items: new Set(["PIN-1"]) },
      { ...SESSION, statuses: true, turnsFrom: 2 },
    );
    expect(one).toEqual({ ...SESSION, statuses: true, turnsFrom: 2, items: new Set(["PIN-1"]) });
    const both = merge({ ...SESSION, reviews: new Set(["r_1"]) }, { ...SESSION, reviews: new Set(["r_2"]) });
    expect(both).toMatchObject({ reviews: new Set(["r_1", "r_2"]) });
    expect(merge({ ...SESSION, items: "all" }, { ...SESSION, items: new Set(["PIN-1"]) })).toMatchObject({
      items: "all",
    });
    expect(merge({ ...SESSION, statuses: true }, WHOLE)).toEqual(WHOLE);
    expect(merge(null, SESSION)).toEqual(SESSION);
  });

  test("asks the core for the lists it reads", () => {
    expect(ask(SESSION)).toEqual({ parts: [] });
    expect(ask({ ...SESSION, turnsFrom: 3, items: new Set(["PIN-1"]), reviews: "all" })).toEqual({
      parts: ["turns", "comments", "item_events", "items"],
      from_turn: 3,
      item: ["PIN-1"],
    });
  });
});

describe("a part read again", () => {
  test("replaces the turns from the first one asked for", () => {
    const prev = [turn(1), turn(2), turn(3)];
    expect(mergeTurns(prev, [turn(2, "done"), turn(3), turn(4)], 2)).toEqual([
      turn(1),
      turn(2, "done"),
      turn(3),
      turn(4),
    ]);
    expect(mergeTurns(prev, [], 4)).toEqual(prev);
    expect(mergeTurns(prev, [turn(1)], undefined)).toEqual([turn(1)]);
  });

  test("replaces an item's comments and events, in the core's order", () => {
    const prev = [comment("c1", "PIN-1", "1"), comment("c2", "PIN-2", "2"), comment("c3", "PIN-1", "3")];
    const read = [comment("c2", "PIN-2", "2"), comment("c4", "PIN-2", "4")];
    expect(mergeOfItems(prev, read, new Set(["PIN-2"]), commentOrder).map((c) => c.id)).toEqual([
      "c1",
      "c2",
      "c3",
      "c4",
    ]);
    // an item whose comments are gone loses them
    expect(mergeOfItems(prev, [], new Set(["PIN-1"]), commentOrder).map((c) => c.id)).toEqual(["c2"]);
    const events = [event(1, "PIN-1"), event(3, "PIN-1")];
    expect(mergeOfItems(events, [event(2, "PIN-2")], new Set(["PIN-2"]), eventOrder).map((e) => e.id)).toEqual([
      1, 2, 3,
    ]);
  });

  test("replaces the reviews asked for, adds new ones last and drops those gone", () => {
    const prev = [review("r_1"), review("r_2"), review("r_3")];
    const read = [review("r_2", "Changed"), review("r_4")];
    expect(mergeReviews(prev, read, new Set(["r_2", "r_3", "r_4"]))).toEqual([
      review("r_1"),
      review("r_2", "Changed"),
      review("r_4"),
    ]);
  });
});

describe("a notice", () => {
  test("applies the messages it carries", () => {
    const prev = [message(1), message(2)];
    const sent = notice("session_message_sent", { session: about({ message: message(3) }) });
    expect(applyMessages(prev, sent)).toEqual([message(1), message(2), message(3)]);
    const delivered = notice("session_messages_delivered", {
      session: about({ messages: [message(1, "delivered"), message(2, "delivered")] }),
    });
    expect(applyMessages(prev, delivered)).toEqual([message(1, "delivered"), message(2, "delivered")]);
    const deleted = notice("session_message_deleted", { session: about({ message: message(2) }) });
    expect(applyMessages(prev, deleted)).toEqual([message(1)]);
  });

  test("shows a presence or a status at once, and loads what it does not carry", () => {
    const presence = { state: "working", attention: "working" };
    expect(change(notice("session_presence", { session: about({ presence }) }), false)).toEqual({ presence });
    const step = { id: 7, text: "Fix it", kind: "step", at: "2026-12-01T10:00:00Z" };
    expect(change(notice("session_status", { session: about({ status: step }) }), false)).toEqual({
      status: step,
      load: SESSION,
    });
    // a note's text is not in its notice
    const note = { ...step, kind: "note", text: "" };
    expect(change(notice("session_status", { session: about({ status: note }) }), false).load).toEqual({
      ...SESSION,
      statuses: true,
    });
    expect(change(notice("session_turn", { session: about({ turn: 5 }) }), false).load).toEqual({
      ...SESSION,
      turnsFrom: 4,
    });
    expect(change(notice("session_message_state", { session: about({ message: message(1) }) }), false)).toEqual({
      messages: true,
    });
  });

  test("about an item or a review loads only that one", () => {
    const item = { id: "w_1", key: "PIN-1", agent: "claude-code", session: "s-1" };
    expect(change(notice("item_changed", { item }), true).load).toEqual({ ...SESSION, items: new Set(["PIN-1"]) });
    expect(change(notice("decided", { review_id: "r_1" }), false).load).toEqual({
      ...SESSION,
      reviews: new Set(["r_1"]),
    });
    // a star or a new round changes every round
    expect(change(notice("starred", { review_id: "r_1" }), false).load).toEqual({ ...SESSION, reviews: "all" });
    const round = { id: "r_2", revises: "r_1" } as Review;
    expect(change(notice("created", { review_id: "r_2", review: round }), false).load).toEqual({
      ...SESSION,
      reviews: "all",
    });
  });

  test("of any other kind loads the whole thread", () => {
    expect(change(notice("prefix_changed", { item: { repo: "acme", prefix: "ACME" } }), true).load).toEqual(WHOLE);
    expect(change(notice("session_deleted", { session: about({}) }), false).load).toEqual(WHOLE);
  });
});
