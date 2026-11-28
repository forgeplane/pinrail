// What the side panel shows of sessions: their groups by the attention they
// ask, their names, and a session's thread as one list in time order.

import {
  splitPicks,
  type Attention,
  type Review,
  type Session,
  type SessionMessage,
  type SessionStatus,
  type SessionTurn,
} from "@pinrail/client";

export type Group = { key: string; label: string; sessions: Session[] };

const GROUPS: { key: string; label: string; holds: Attention[] }[] = [
  { key: "needs_you", label: "Needs you", holds: ["needs_you"] },
  { key: "working", label: "Working", holds: ["working"] },
  { key: "finished", label: "Finished", holds: ["finished"] },
  { key: "idle", label: "Idle", holds: ["idle", "unknown"] },
  { key: "stopped", label: "Stopped", holds: ["stopped"] },
];

/** The sessions in their groups, each newest first, without empty groups. */
export function groupSessions(sessions: Session[]): Group[] {
  return GROUPS.map(({ key, label, holds }) => ({
    key,
    label,
    sessions: sessions
      .filter((s) => holds.includes(s.attention ?? "unknown"))
      .sort((a, b) => b.last_at.localeCompare(a.last_at)),
  })).filter((g) => g.sessions.length > 0);
}

/** The name the app shows for a session. */
export function sessionName(session: Session): string {
  return session.name || session.generated_name || session.title || session.id;
}

/** The line under a session's name: what it does, and where. */
export function sessionLine(session: Session): string {
  const doing = session.status?.text || session.title;
  const where = session.repo?.split("/").pop();
  return [doing, where].filter(Boolean).join(" · ");
}

/** The number of sessions that need the person, for the icon's badge. */
export function needingYou(sessions: Session[]): number {
  return sessions.filter((s) => s.attention === "needs_you").length;
}

export type Entry =
  | { kind: "prompt"; at: string; text: string }
  | { kind: "reply"; at: string; text: string }
  | { kind: "status"; at: string; status: SessionStatus }
  | { kind: "message"; at: string; message: SessionMessage }
  | { kind: "review"; at: string; review: Review };

/** A session's thread, oldest first: the person's prompts and messages, the
 *  agent's replies and statuses, and its questions and reviews. */
export function thread(detail: {
  items: Review[];
  statuses: SessionStatus[];
  messages: SessionMessage[];
  turns?: SessionTurn[];
}): Entry[] {
  const entries: Entry[] = [];
  for (const turn of detail.turns ?? []) {
    if (turn.prompt) entries.push({ kind: "prompt", at: turn.started_at, text: turn.prompt });
    const replies = turn.replies?.length
      ? turn.replies
      : turn.reply
        ? [{ at: turn.ended_at ?? turn.started_at, text: turn.reply }]
        : [];
    for (const reply of replies) entries.push({ kind: "reply", at: reply.at, text: reply.text });
  }
  for (const status of detail.statuses) entries.push({ kind: "status", at: status.at, status });
  for (const message of detail.messages) entries.push({ kind: "message", at: message.sent_at, message });
  for (const review of detail.items) entries.push({ kind: "review", at: review.created_at, review });
  return entries.sort((a, b) => a.at.localeCompare(b.at));
}

/** What became of a message the person sent, in a few words. */
export function messageState(message: SessionMessage): string {
  switch (message.state) {
    case "delivered":
    case "typed":
      return "Delivered";
    case "typing":
    case "claimed":
      return "Typing into the terminal";
    case "unconfirmed":
      return "Typed, not confirmed";
    default:
      return message.route === "type" ? "Waiting to be typed" : "Waiting for the agent's next status";
  }
}

/** A message that carries picks: the person's own text, and the feedback
 *  the panel added, with a short summary of it, such as
 *  "Feedback on /settings · 2 picks". */
export function splitFeedback(text: string): {
  said: string;
  feedback: { summary: string; body: string } | null;
} {
  const at = text.startsWith("Feedback on ") ? 0 : text.indexOf("\n\nFeedback on ");
  if (at < 0) return { said: text, feedback: null };
  const said = text.slice(0, at).trim();
  const body = text.slice(at).trim();
  const page = /^Feedback on (\S+)/.exec(body)?.[1] ?? "";
  let where = page;
  try {
    where = new URL(page).pathname;
  } catch {
    // not an address: as it is
  }
  const picks = splitPicks(said).filter((part) => typeof part !== "string").length;
  return { said, feedback: { summary: `Feedback on ${where} · ${picks === 1 ? "1 pick" : `${picks} picks`}`, body } };
}
