// A session's thread: its questions and reviews, and between them the
// statuses the agent reported, its turns and the messages it received, in
// the order they happened. Statuses in a row with nothing between them are
// one group, and the agent saying it starts a stage, or has finished, is a
// line of its own. The app and the browser extension's side panel both
// show it.

import { withoutAttachments } from "./attachedPaths";
import type { Delegated, Run } from "./runtime";
import type { Review, SessionComment, SessionItemEvent, SessionMessage, SessionStatus, SessionTurn } from "./types";

/** Which round a review's card shows, of how many. */
export type Round = { n: number; of: number };

export type ThreadEntry =
  | { kind: "item"; review: Review; round?: Round }
  | { kind: "revised"; review: Review; round: number | null; card: Review }
  | { kind: "withdrawn"; review: Review; card: Review }
  | { kind: "statuses"; statuses: SessionStatus[] }
  | { kind: "started"; status: SessionStatus }
  | { kind: "finished"; status: SessionStatus }
  | { kind: "note"; status: SessionStatus }
  | { kind: "message"; message: SessionMessage }
  | { kind: "comment"; comment: SessionComment }
  | { kind: "itemEvents"; events: SessionItemEvent[] }
  /** a turn's prompt, where it started, or its reply or how it ended, where
   *  it ended */
  | { kind: "turn"; turn: SessionTurn; part: "prompt" | "end" }
  /** a reply of a turn that went on after it, where it came: every reply
   *  but the latest, which shows where the turn ended */
  | { kind: "turnReply"; turn: SessionTurn; reply: number }
  /** a message the person queued in the terminal while the turn ran,
   *  where it was queued */
  | { kind: "turnQueued"; turn: SessionTurn; queued: number }
  /** a run Pinrail started, where it started or where it ended */
  | { kind: "run"; run: Run; ended: boolean }
  /** a session the agent started or stopped, or a message it sent one */
  | { kind: "delegated"; delegation: Delegation };

/** What the session's agent did with another session, as a line in its
 *  thread: `text` is the first task or the message. */
export type Delegation = {
  key: string;
  action: "started" | "sent" | "stopped";
  at: string;
  session: { agent: string; id: string; name?: string };
  /** the other sessions the same message went to */
  also?: { agent: string; id: string; name?: string }[];
  text: string | null;
};

/** How long after a message the same text sent to another session still
 *  counts as the same message. */
const SAME_MESSAGE_MS = 60_000;

/** The lines of what the session's agent did with other sessions: each
 *  session it started, each message it sent, and each it stopped. A message
 *  sent to several sessions at once is one line. */
export function delegations(delegated: Delegated): Delegation[] {
  const lines: Delegation[] = [];
  for (const run of delegated.runs) {
    if (!run.session) continue;
    lines.push({
      key: `start-${run.id}`,
      action: "started",
      at: run.started_at,
      session: run.session,
      text: run.task ?? null,
    });
    // stopped by the agent that started it, which a run it started lists
    const stopper = run.stopped_by;
    if (run.ended_at && stopper && stopper.agent === run.parent?.agent && stopper.id === run.parent?.id)
      lines.push({ key: `stop-${run.id}`, action: "stopped", at: run.ended_at, session: run.session, text: null });
  }
  // the latest line of each text
  const said = new Map<string, Delegation>();
  for (const { to, message } of delegated.sent) {
    const same = said.get(message.text);
    const known = same && [same.session, ...(same.also ?? [])].some((s) => s.agent === to.agent && s.id === to.id);
    if (same && !known && Math.abs(Date.parse(message.sent_at) - Date.parse(same.at)) <= SAME_MESSAGE_MS) {
      same.also = [...(same.also ?? []), to];
      continue;
    }
    const line: Delegation = {
      key: `sent-${message.id}`,
      action: "sent",
      at: message.sent_at,
      session: to,
      text: message.text,
    };
    said.set(message.text, line);
    lines.push(line);
  }
  return lines;
}

/** An entry's key among the thread's entries, the same as long as the
 *  entry is there: by the record it shows, or the first of those it groups. */
export function entryKey(entry: ThreadEntry): string {
  switch (entry.kind) {
    case "message":
      return `m-${entry.message.id}`;
    case "statuses":
      return `s-${entry.statuses[0].id}`;
    case "started":
    case "finished":
    case "note":
      return `s-${entry.status.id}`;
    case "itemEvents":
      return `e-${entry.events[0].id}`;
    case "comment":
      return `c-${entry.comment.id}`;
    case "turn":
      return `t-${entry.turn.turn}-${entry.part}`;
    case "turnReply":
      return `t-${entry.turn.turn}-reply-${entry.reply}`;
    case "turnQueued":
      return `t-${entry.turn.turn}-queued-${entry.queued}`;
    case "run":
      return `r-${entry.run.id}-${entry.ended}`;
    case "delegated":
      return `d-${entry.delegation.key}`;
    case "revised":
      return `v-${entry.review.id}`;
    case "withdrawn":
      return `w-${entry.review.id}`;
    case "item":
      return entry.review.id;
  }
}

/** Each review's rounds among the items, oldest first, by the id of each
 *  of its rounds. A round that revises one from elsewhere starts a review. */
function roundsOf(items: Review[]): Map<string, Review[]> {
  const out = new Map<string, Review[]>();
  for (const review of items) {
    const chain = (review.revises && out.get(review.revises)) || [];
    chain.push(review);
    out.set(review.id, chain);
  }
  return out;
}

/** The newest round of each review, and the questions, in their order. */
export function newestRounds(items: Review[]): Review[] {
  const rounds = roundsOf(items);
  return items.filter((review) => rounds.get(review.id)!.at(-1) === review);
}

/** Whether a message still waits on the agent: queued, being handed over
 *  or typed, or typed with no confirmation. It shows in the queue above the
 *  message box, not in the timeline, until the agent receives it. A message
 *  typed into an agent that cannot confirm it counts as received. */
export const waitsOnAgent = (message: SessionMessage) => {
  const state = message.state ?? (message.delivered_at ? "delivered" : "queued");
  return state !== "delivered" && state !== "typed";
};

/** When a waiting message goes to the agent, in a few words, beside it in
 *  the queue: with its next status, after the turn it works on, once it is
 *  idle, or what is happening to it now. */
export function waitsUntil(message: SessionMessage): string {
  switch (message.state ?? "queued") {
    case "claimed":
      return "being handed over";
    case "typing":
      return "being typed";
    case "unconfirmed":
      return "not confirmed";
    default:
      switch (message.held) {
        case "starting":
          return "once it has started";
        case "working":
          return "after this turn";
        case "needs_input":
          return "once it is answered";
        case "not_foreground":
          return "once its terminal is back";
        default:
          return message.route === "type" ? "when it is idle" : "with its next status";
      }
  }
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

/** How far apart a turn's start and the confirmation of the message typed
 *  as its prompt can be: the same report sets both. */
const TYPED_PROMPT_WITHIN_MS = 5_000;

/** A message's or a prompt's text as the two are compared: its lines
 *  ending in \n, without the paths of its files and the `[Image #N]` an
 *  agent shows in their place, as the core does when it confirms one. */
const comparable = (s: string) => withoutAttachments(s.replace(/\r\n?/g, "\n")).trim();

type Typed = { at: number; message: SessionMessage; text?: string };

/** The messages typed into the terminal that the agent received, by the
 *  time they were, for `withoutTypedPrompt` to look at only those near a turn's
 *  start. A time that does not parse is near every turn, as it was when
 *  each turn compared every message. */
function typedMessages(messages: SessionMessage[]): { byTime: Typed[]; unparsed: Typed[] } {
  const byTime: Typed[] = [];
  const unparsed: Typed[] = [];
  for (const message of messages) {
    if (message.route !== "type" || waitsOnAgent(message)) continue;
    // one typed into an agent that cannot confirm it, when it was sent
    const at = Date.parse(message.delivered_at ?? message.sent_at);
    (Number.isNaN(at) ? unparsed : byTime).push({ at, message });
  }
  byTime.sort((a, b) => a.at - b.at);
  return { byTime, unparsed };
}

/** The turn without its prompt when the prompt is a message the person
 *  sent from Pinrail, typed into the terminal and delivered as the turn
 *  began: the thread shows it once, as the message. */
function withoutTypedPrompt(turn: SessionTurn, typed: ReturnType<typeof typedMessages>): SessionTurn {
  if (turn.prompt === null) return turn;
  const prompt = comparable(turn.prompt);
  const started = Date.parse(turn.started_at);
  const matches = (candidate: Typed) => {
    candidate.text ??= comparable(candidate.message.text);
    // a prompt the core cut short is the start of the message; a message
    // of files alone has a prompt of files alone
    if (!candidate.text) return !prompt && !!candidate.message.text.trim();
    return prompt.startsWith(candidate.text) || (turn.prompt_cut && candidate.text.startsWith(prompt));
  };
  const { byTime, unparsed } = typed;
  let near: Typed[];
  if (Number.isNaN(started)) near = byTime;
  else {
    // the first delivered no earlier than the window's start
    let low = 0;
    let high = byTime.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (byTime[mid].at < started - TYPED_PROMPT_WITHIN_MS) low = mid + 1;
      else high = mid;
    }
    near = [];
    for (let i = low; i < byTime.length && byTime[i].at <= started + TYPED_PROMPT_WITHIN_MS; i++) near.push(byTime[i]);
  }
  const found = near.some(matches) || unparsed.some(matches);
  return found ? { ...turn, prompt: null, prompt_cut: false } : turn;
}

/** The items, the statuses, what the agent did to work items and its
 *  comments on them, and the messages the agent received, oldest first, by
 *  their times, which the core keeps to the microsecond. Within one time, a
 *  withdrawn review's line goes first, then a review, a status, a work item
 *  change, a comment and a message: older times, kept to the second, share
 *  one often.
 *
 *  A review shows once, by its newest round, where its first round was
 *  sent. A later round adds a line where it was sent, unless only
 *  statuses came between it and the round before. A review the agent
 *  withdrew adds a line by the time it did. */
export function timeline(
  items: Review[],
  statuses: SessionStatus[],
  messages: SessionMessage[] = [],
  comments: SessionComment[] = [],
  itemEvents: SessionItemEvent[] = [],
  turns: SessionTurn[] = [],
  runs: Run[] = [],
  delegated: Delegation[] = [],
): ThreadEntry[] {
  const rounds = roundsOf(items);
  type Happened =
    | { kind: "withdrawn"; review: Review }
    | { kind: "review"; review: Review }
    | { kind: "status"; status: SessionStatus }
    | { kind: "itemEvent"; event: SessionItemEvent }
    | { kind: "comment"; comment: SessionComment }
    | { kind: "message"; message: SessionMessage }
    | { kind: "turn"; turn: SessionTurn; part: "prompt" | "end" }
    | { kind: "turnReply"; turn: SessionTurn; reply: number }
    | { kind: "turnQueued"; turn: SessionTurn; queued: number }
    | { kind: "run"; run: Run; ended: boolean }
    | { kind: "delegated"; delegation: Delegation };
  // a run starts before the turns and the reports it brings, and ends
  // after them
  const RANK = {
    run: -1,
    withdrawn: 0,
    review: 1,
    status: 2,
    itemEvent: 3,
    comment: 4,
    message: 5,
    delegated: 5,
    turnReply: 6,
    turnQueued: 6,
    turn: 6,
  } as const;
  const all: { at: number; happened: Happened }[] = [];
  for (const review of items) {
    all.push({ at: Date.parse(review.created_at), happened: { kind: "review", review } });
    // a line where the agent withdrew it. A new round withdraws the one it
    // replaces, which needs no line, and questions and a feedback report
    // say so themselves
    if (review.status !== "withdrawn" || !review.withdrawn_at || review.kind !== "review") continue;
    const chain = rounds.get(review.id)!;
    const next = chain[chain.indexOf(review) + 1];
    if (next && review.withdrawn_reason === `superseded by ${next.id}`) continue;
    all.push({ at: Date.parse(review.withdrawn_at), happened: { kind: "withdrawn", review } });
  }
  for (const status of statuses) all.push({ at: Date.parse(status.at), happened: { kind: "status", status } });
  for (const event of itemEvents) all.push({ at: Date.parse(event.at), happened: { kind: "itemEvent", event } });
  for (const comment of comments)
    all.push({ at: Date.parse(comment.created_at), happened: { kind: "comment", comment } });
  // a message shows where the agent received it, once it has; one that
  // still waits is in the queue above the message box
  for (const message of messages)
    if (!waitsOnAgent(message))
      all.push({ at: Date.parse(message.delivered_at ?? message.sent_at), happened: { kind: "message", message } });
  const typed = typedMessages(messages);
  // the turns by when they started, for a turn the next prompt closed
  const startedAt = new Map<number, SessionTurn[]>();
  for (const turn of turns) {
    const at = Date.parse(turn.started_at);
    if (Number.isNaN(at)) continue;
    const same = startedAt.get(at);
    if (same) same.push(turn);
    else startedAt.set(at, [turn]);
  }
  for (const turn of turns) {
    // its prompt where it started, unless the person's message shows it
    // already, and its reply where it ended, after what it did meanwhile
    const shown = withoutTypedPrompt(turn, typed);
    if (shown.prompt !== null)
      all.push({ at: Date.parse(shown.started_at), happened: { kind: "turn", turn: shown, part: "prompt" } });
    // a turn the next prompt closed, as a message sent while the agent
    // works does, ended when that prompt came: the prompt shows that
    // already, and nothing says the agent stopped
    const closedByPrompt =
      shown.end_kind === "interrupted" &&
      shown.reply === null &&
      (startedAt.get(Date.parse(turn.ended_at!)) ?? []).some((t) => t !== turn);
    // a turn that went on after it finished: each earlier reply where it came
    const earlier = (shown.replies ?? []).slice(0, -1);
    earlier.forEach((reply, i) =>
      all.push({ at: Date.parse(reply.at), happened: { kind: "turnReply", turn: shown, reply: i } }),
    );
    // each message queued in the terminal meanwhile, where it was queued,
    // unless the person's message shows it already
    (turn.queued ?? []).forEach((queued, i) => {
      const asTurn = { ...turn, started_at: queued.at, prompt: queued.text, prompt_cut: queued.cut };
      if (withoutTypedPrompt(asTurn, typed).prompt === null) return;
      all.push({ at: Date.parse(queued.at), happened: { kind: "turnQueued", turn: shown, queued: i } });
    });
    if ((shown.ended_at || shown.reply !== null) && !closedByPrompt)
      all.push({
        at: Date.parse(shown.ended_at ?? shown.started_at),
        happened: { kind: "turn", turn: shown, part: "end" },
      });
  }
  for (const run of runs) {
    all.push({ at: Date.parse(run.started_at), happened: { kind: "run", run, ended: false } });
    if (run.ended_at) all.push({ at: Date.parse(run.ended_at) + 0.5, happened: { kind: "run", run, ended: true } });
  }
  for (const delegation of delegated)
    all.push({ at: Date.parse(delegation.at), happened: { kind: "delegated", delegation } });
  // a stable sort keeps each list's own order within one time
  all.sort((a, b) => a.at - b.at || RANK[a.happened.kind] - RANK[b.happened.kind]);

  const entries: ThreadEntry[] = [];
  let group: SessionStatus[] = [];
  const close = () => {
    if (group.length) entries.push({ kind: "statuses", statuses: group });
    group = [];
  };
  for (const { happened } of all) {
    if (happened.kind === "status") {
      const status = happened.status;
      if (status.kind === "step") group.push(status);
      else {
        close();
        entries.push({
          kind: status.kind === "start" ? "started" : status.kind === "note" ? "note" : "finished",
          status,
        });
      }
      continue;
    }
    close();
    if (happened.kind === "comment") entries.push({ kind: "comment", comment: happened.comment });
    else if (happened.kind === "turn") entries.push({ kind: "turn", turn: happened.turn, part: happened.part });
    else if (happened.kind === "turnReply")
      entries.push({ kind: "turnReply", turn: happened.turn, reply: happened.reply });
    else if (happened.kind === "turnQueued")
      entries.push({ kind: "turnQueued", turn: happened.turn, queued: happened.queued });
    else if (happened.kind === "run") entries.push({ kind: "run", run: happened.run, ended: happened.ended });
    else if (happened.kind === "delegated") entries.push({ kind: "delegated", delegation: happened.delegation });
    else if (happened.kind === "itemEvent") {
      // the same change to several items in a row is one line
      const last = entries[entries.length - 1];
      const same = (e: SessionItemEvent) => e.kind === happened.event.kind && e.attrs?.to === happened.event.attrs?.to;
      if (last?.kind === "itemEvents" && same(last.events[0])) last.events.push(happened.event);
      else entries.push({ kind: "itemEvents", events: [happened.event] });
    } else if (happened.kind === "message") entries.push({ kind: "message", message: happened.message });
    else if (happened.kind === "withdrawn") {
      const review = happened.review;
      entries.push({ kind: "withdrawn", review, card: rounds.get(review.id)!.at(-1)! });
    } else {
      const review = happened.review;
      const chain = rounds.get(review.id)!;
      const [first, newest] = [chain[0], chain[chain.length - 1]];
      // the rounds are counted only from the first, which they are not when
      // it revises one from elsewhere
      const counted = !first.revises;
      const n = chain.indexOf(review) + 1;
      if (n === 1) {
        const round = counted && chain.length > 1 ? { n: chain.length, of: chain.length } : undefined;
        entries.push({ kind: "item", review: newest, round });
      } else {
        const before = [...entries].reverse().find((e) => e.kind !== "statuses");
        const follows =
          (before?.kind === "item" && before.review === newest) ||
          (before?.kind === "revised" && before.card === newest);
        if (!follows) entries.push({ kind: "revised", review, round: counted ? n : null, card: newest });
      }
    }
  }
  close();
  return entries;
}

/** A stage the agent started: its start, how it ended if it said, and
 *  whether it is the one the agent works on now. */
export type ThreadStage = { start: SessionStatus; done: SessionStatus | null; current: boolean };

/** The stages the agent started, oldest first. A done ends the stage before
 *  it; a stage followed by another start ended without a word. */
export function stages(statuses: SessionStatus[]): ThreadStage[] {
  const all: ThreadStage[] = [];
  for (const status of statuses) {
    const open = all[all.length - 1];
    if (status.kind === "start") all.push({ start: status, done: null, current: false });
    else if (status.kind === "done" && open && !open.done) open.done = status;
  }
  const last = all[all.length - 1];
  if (last && !last.done) {
    const later = statuses.slice(statuses.indexOf(last.start) + 1);
    last.current = !later.some((s) => s.kind === "done");
  }
  return all;
}

/** The reviews each stage sent, by the id of the status that started it:
 *  the reviews after its start in the timeline, up to the next start.
 *  Questions are left out. */
export function stageReviews(entries: ThreadEntry[]): Map<number, Review[]> {
  const out = new Map<number, Review[]>();
  let stage: number | null = null;
  for (const entry of entries) {
    if (entry.kind === "started") {
      stage = entry.status.id;
      out.set(stage, []);
    } else if (entry.kind === "item" && stage !== null && entry.review.kind === "review") {
      out.get(stage)!.push(entry.review);
    }
  }
  return out;
}
