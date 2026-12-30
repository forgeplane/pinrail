// What a live notice changes in an open session thread, and how the thread
// takes in what the core answers with: a notice that carries all of a
// change is applied as it is, one that names what changed loads only that
// part of the thread, and anything else loads the whole thread again.

import type { ThreadParts } from "../../api/client";
import type {
  Notice,
  Presence,
  Review,
  SessionComment,
  SessionItemEvent,
  SessionMessage,
  SessionStatus,
  SessionTurn,
} from "../../api/types";

/** What a load reads: the whole thread, or the session with some of its
 *  lists. `turnsFrom` reads the turns from that number on, and `items` and
 *  `reviews` read the entries of those item keys and review ids, or all of
 *  them with `"all"`. */
export type Wanted = { whole: true } | Parts;
/** What a load that reads part of the thread reads. */
export type Parts = {
  whole: false;
  statuses: boolean;
  messages: boolean;
  turnsFrom?: number;
  items?: Set<string> | "all";
  reviews?: Set<string> | "all";
};

export const WHOLE: Wanted = { whole: true };
/** The session alone, as its header shows it. */
export const SESSION: Parts = { whole: false, statuses: false, messages: false };

const union = (a?: Set<string> | "all", b?: Set<string> | "all"): Set<string> | "all" | undefined =>
  a === "all" || b === "all" ? "all" : a && b ? new Set([...a, ...b]) : (a ?? b);

/** What two loads read, together. */
export function merge(a: Wanted | null, b: Wanted): Wanted {
  if (!a) return b;
  if (a.whole || b.whole) return WHOLE;
  const from = [a.turnsFrom, b.turnsFrom].filter((n) => n !== undefined);
  return {
    whole: false,
    statuses: a.statuses || b.statuses,
    messages: a.messages || b.messages,
    turnsFrom: from.length ? Math.min(...from) : undefined,
    items: union(a.items, b.items),
    reviews: union(a.reviews, b.reviews),
  };
}

/** The request of a load that reads part of the thread. */
export function ask(wanted: Parts): ThreadParts {
  const parts: ThreadParts["parts"] = [];
  if (wanted.statuses) parts.push("statuses");
  if (wanted.messages) parts.push("messages");
  if (wanted.turnsFrom !== undefined) parts.push("turns");
  if (wanted.items) parts.push("comments", "item_events");
  if (wanted.reviews) parts.push("items");
  return {
    parts,
    from_turn: wanted.turnsFrom || undefined,
    item: wanted.items instanceof Set ? [...wanted.items] : undefined,
    review: wanted.reviews instanceof Set ? [...wanted.reviews] : undefined,
  };
}

/** The turns, with those from `from` on as the core reads them now. */
export function mergeTurns(prev: SessionTurn[], read: SessionTurn[], from: number | undefined): SessionTurn[] {
  if (!from) return read;
  // the core reads from the first turn numbered `from` or more, in the
  // thread's order
  const cut = prev.findIndex((t) => t.turn >= Math.min(from, read[0]?.turn ?? from));
  return [...(cut < 0 ? prev : prev.slice(0, cut)), ...read];
}

/** The entries of some work items, as the core reads them now: those of
 *  the keys asked for are replaced, in the core's order. */
export function mergeOfItems<T extends SessionComment | SessionItemEvent>(
  prev: T[],
  read: T[],
  keys: Set<string> | "all",
  order: (a: T, b: T) => number,
): T[] {
  if (keys === "all") return read;
  const of = new Set([...keys, ...read.map((e) => e.item.key)]);
  return [...prev.filter((e) => !of.has(e.item.key)), ...read].sort(order);
}

export const commentOrder = (a: SessionComment, b: SessionComment) =>
  a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
export const eventOrder = (a: SessionItemEvent, b: SessionItemEvent) => a.id - b.id;

/** The reviews, with those of the ids asked for as the core reads them
 *  now: changed in place, new ones last, and those it no longer has gone. */
export function mergeReviews(prev: Review[], read: Review[], ids: Set<string> | "all"): Review[] {
  if (ids === "all") return read;
  const byId = new Map(read.map((r) => [r.id, r]));
  const kept = prev.filter((r) => !ids.has(r.id) || byId.has(r.id)).map((r) => byId.get(r.id) ?? r);
  const known = new Set(prev.map((r) => r.id));
  return [...kept, ...read.filter((r) => !known.has(r.id))];
}

/** The messages after a notice that carries them: sent, moved to another
 *  state or delivered, or deleted. */
export function applyMessages(prev: SessionMessage[], notice: Notice): SessionMessage[] {
  const about = notice.session as { message?: SessionMessage; messages?: SessionMessage[] } | undefined;
  if (notice.kind === "session_message_deleted")
    return about?.message ? prev.filter((m) => m.id !== about.message!.id) : prev;
  const changed = about?.messages ?? (about?.message ? [about.message] : []);
  if (!changed.length) return prev;
  const byId = new Map(changed.map((m) => [m.id, m]));
  const known = new Set(prev.map((m) => m.id));
  // a notice does not say who else got the message
  const after = (m: SessionMessage) => ({
    ...byId.get(m.id)!,
    ...(m.also_to ? { also_to: m.also_to } : {}),
  });
  return [...prev.map((m) => (byId.has(m.id) ? after(m) : m)), ...changed.filter((m) => !known.has(m.id))].sort(
    (a, b) => a.id - b.id,
  );
}

/** What a notice about the thread changes: what it carries in full, which
 *  the thread applies at once, and what to load. */
export type Change = {
  presence?: Presence;
  status?: SessionStatus;
  messages?: boolean;
  load?: Wanted;
};

const MESSAGES = new Set([
  "session_message_sent",
  "session_message_deleted",
  "session_messages_delivered",
  "session_message_state",
]);
/** What changes a review, by its id, which then reads it alone. */
const REVIEW = new Set([
  "created",
  "viewed",
  "decided",
  "withdrawn",
  "expired",
  "discarded",
  "plugin_changed",
  "review_deleted",
]);
/** What changes every round of a review: a star, which each round
 *  reports, and a new round, which each earlier round names. */
const ROUNDS = new Set(["starred", "unstarred"]);

/** What a notice the thread is about changes in it. */
export function change(notice: Notice, item: boolean): Change {
  const about = notice.session as
    { presence?: Presence; status?: SessionStatus; turn?: number; message?: SessionMessage } | undefined;
  switch (notice.kind) {
    case "session_presence":
    case "session_seen":
      return about?.presence ? { presence: about.presence } : { load: SESSION };
    case "session_status":
      // a note's text is left out of its notice
      return about?.status && about.status.kind !== "note"
        ? { status: about.status, load: SESSION }
        : { load: { ...SESSION, statuses: true } };
    case "session_turn":
      // opening a turn may end the one before it
      return { load: { ...SESSION, turnsFrom: Math.max(1, (about?.turn ?? 1) - 1) } };
    case "session_archived":
    case "session_unarchived":
    case "session_pinned":
    case "session_unpinned":
    case "session_moved":
      return { load: SESSION };
  }
  if (MESSAGES.has(notice.kind)) return { messages: true };
  const changed = notice.item as { key?: string } | undefined;
  if (item && (notice.kind === "item_changed" || notice.kind === "item_deleted") && changed?.key)
    return { load: { ...SESSION, items: new Set([changed.key]) } };
  if (ROUNDS.has(notice.kind) || (notice.kind === "created" && notice.review?.revises))
    return { load: { ...SESSION, reviews: "all" } };
  if (REVIEW.has(notice.kind) && notice.review_id)
    return { load: { ...SESSION, reviews: new Set([notice.review_id]) } };
  return { load: WHOLE };
}
