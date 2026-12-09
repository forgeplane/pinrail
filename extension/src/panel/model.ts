// What the side panel shows of sessions: their groups by the attention they
// ask, their names, and a session's thread as one list in time order.

import {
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

/** What the session list names a session by: its title, or else its name. */
export function sessionTitle(session: Session): string {
  return session.title || sessionName(session);
}

/** Where a session works, as the app names it: its repository, such as
 *  `forgeplane/pinrail`, or else its folder, and its branch. */
export function sessionWhere(session: Session): { place: string | null; branch: string | null } {
  const place = session.repo ?? session.folder?.split("/").filter(Boolean).pop() ?? null;
  return { place, branch: session.ref };
}

/** How long ago a session last did something, as the list says it: now, 5 min, 2 h, 3 d. */
export function sessionAge(session: Session, now: number): string {
  const minutes = Math.floor((now - Date.parse(session.last_at)) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}

/** How many questions and reviews of a session wait for the person. */
export function waitingOn(session: Session): number {
  return session.waiting.questions + session.waiting.reviews;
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

/** How far apart a turn's start and a typed message's delivery can be when they are the same prompt. */
const TYPED_PROMPT_WITHIN_MS = 10_000;

/** Text normalized for comparing a typed message against the turn prompt it became. */
const comparable = (text: string) =>
  withoutFilePaths(text.replace(/\r\n?/g, "\n"))
    .replace(/\[Image #\d+\]/g, "")
    .trim();

/** Whether a turn's prompt duplicates a message the person sent from Pinrail
 *  and typed into the terminal: the thread shows it once, as the message. */
function isDuplicateTypedPrompt(turn: SessionTurn, messages: SessionMessage[]): boolean {
  if (!turn.prompt) return false;
  const prompt = comparable(turn.prompt);
  const started = Date.parse(turn.started_at);
  return messages.some((message) => {
    if (message.route !== "type") return false;
    const delivered =
      message.delivered_at ?? (message.state === "typed" || message.state === "delivered" ? message.sent_at : null);
    if (!delivered) return false;
    const at = Date.parse(delivered);
    if (!Number.isNaN(started) && !Number.isNaN(at) && Math.abs(at - started) > TYPED_PROMPT_WITHIN_MS) return false;
    const sent = comparable(message.text);
    return sent
      ? prompt.startsWith(sent) || (turn.prompt_cut && sent.startsWith(prompt))
      : !prompt && !!message.text.trim();
  });
}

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
    if (turn.prompt && !isDuplicateTypedPrompt(turn, detail.messages)) {
      entries.push({ kind: "prompt", at: turn.started_at, text: turn.prompt });
    }
    const replies = turn.replies?.length
      ? turn.replies
      : turn.reply
        ? [{ at: turn.ended_at ?? turn.started_at, text: turn.reply }]
        : [];
    for (const reply of replies) entries.push({ kind: "reply", at: reply.at, text: reply.text });
  }
  for (const status of detail.statuses) entries.push({ kind: "status", at: status.at, status });
  for (const message of detail.messages) {
    entries.push({ kind: "message", at: message.delivered_at ?? message.sent_at, message });
  }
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

/** A message or prompt without the `<pinrail>` note and without lines that
 *  are paths of files in a session's folder, such as the screenshot sent
 *  with picks. */
export function withoutFilePaths(text: string): string {
  return text
    .replace(/<pinrail>[\s\S]*?<\/pinrail>\s*/g, "")
    .split("\n")
    .filter((line) => !/^'?\S*\/sessions\/[^/\s]+\/[^/\s]+\/files\/[^/\s]+?'?$/.test(line.trim()))
    .join("\n")
    .trim();
}
