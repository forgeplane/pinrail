// A session's turns and the runs Pinrail started for it, in its thread.

import {
  ChevronRight,
  CircleCheck,
  CircleSlash,
  CircleX,
  Hourglass,
  KeyRound,
  MessageCircleQuestion,
  Play,
  Power,
  ShieldAlert,
  Square,
  TriangleAlert,
  Unplug,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { memo, useEffect, useState } from "react";
import type { Run } from "../../api/runtime";
import type { Session, SessionTurn } from "../../api/types";
import type { Delegation } from "../../lib/sessions";
import { stamp } from "../../lib/format";
import { AgentIcon, agentOf } from "@pinrail/agent-icons";
import { MarkdownHtml } from "../MarkdownHtml";
import { WaitMark } from "../WaitMark";
import { FromAvatar, FromSession, MessageLine, ThreadLine } from "./messages";
import { Link } from "react-router";
import { sessionPath } from "../Thread";
import { attachedParts } from "@pinrail/client";
import { AttachedBadges } from "./AttachedText";
import { MessageMarkdown } from "./MessageMarkdown";
import { Folded } from "@pinrail/thread";

/** How long something lasted, in the largest unit that fits. */
export function lasted(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

/** A prompt, folded to about four lines until it is opened, with what it
 *  names as pills. */
function Excerpt({ text, cut }: { text: string; cut: boolean }) {
  // the attached files and images show as badges under the text
  const attached = attachedParts(text);
  return (
    <div className="thread-turn-text">
      <Folded cut={cut ? "message" : undefined}>
        <MessageMarkdown text={attached.text} />
      </Folded>
      <AttachedBadges files={attached.files} images={attached.images} />
    </div>
  );
}

/** A whole message, with what is attached to it as badges. */
function MessageText({ text }: { text: string }) {
  const attached = attachedParts(text);
  return (
    <>
      <MessageMarkdown text={attached.text} />
      <AttachedBadges files={attached.files} images={attached.images} />
    </>
  );
}

/** What a working agent is doing, as a word that changes every few
 *  seconds. */
const DOING = [
  "Thinking",
  "Pinrailing",
  "Reading",
  "Tinkering",
  "Weighing it up",
  "Sketching",
  "Untangling",
  "Piecing it together",
  "Mulling",
  "Wiring it up",
  "Tracing",
  "Sifting",
  "Polishing",
  "Digging in",
  "Connecting the dots",
  "Checking",
  "Sorting it out",
  "Drafting",
  "Exploring",
  "Testing",
  "Tidying up",
  "Puzzling",
  "Working it out",
  "Fitting it together",
  "Lining it up",
  "Brewing",
  "Bootstrapping",
  "Calculating",
  "Cogitating",
  "Combobulating",
  "Concocting",
  "Contemplating",
  "Cooking",
  "Crafting",
  "Crunching",
  "Deciphering",
  "Deliberating",
  "Doodling",
  "Elucidating",
  "Finagling",
  "Forging",
  "Hatching",
  "Ideating",
  "Improvising",
  "Incubating",
  "Marinating",
  "Moseying",
  "Musing",
  "Noodling",
  "Orchestrating",
  "Percolating",
  "Pondering",
  "Puttering",
  "Reticulating",
  "Ruminating",
  "Simmering",
  "Spelunking",
  "Synthesizing",
  "Unravelling",
  "Whisking",
  "Wrangling",
];
const DOING_EVERY_MS = 3000;

/** The agent at work, at the end of the thread: Pinrail's mark and what it
 *  is doing. */
export function WorkingLine({ name }: { name: string }) {
  const [at, setAt] = useState(() => Math.floor(Math.random() * DOING.length));
  useEffect(() => {
    // the word stays for a person who asks for less motion
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const timer = window.setInterval(() => setAt((n) => (n + 1) % DOING.length), DOING_EVERY_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="thread-turn-working" role="status" aria-label={`${name} is working`} data-testid="turn-working">
      <span className="thread-line-icon">
        <WaitMark size={18} />
      </span>
      <span key={at} className="thread-turn-doing">
        {DOING[at]}…
      </span>
    </div>
  );
}

type Wait = NonNullable<NonNullable<Session["presence"]>["wait"]>;

/** What the agent waits for in its terminal, above the message box. With
 *  `onOpen`, Pinrail runs the agent, and a click anywhere on the line opens
 *  its terminal; without, it runs in a terminal of its own, where the
 *  person answers. */
export function WaitingLine({ name, wait, onOpen }: { name: string; wait: Wait; onOpen?: () => void }) {
  const [Icon, label] =
    wait.kind === "permission"
      ? [ShieldAlert, `${name} needs permission`]
      : wait.kind === "auth"
        ? [KeyRound, `${name} needs you to sign in`]
        : [MessageCircleQuestion, `${name} asks`];
  const detail = wait.kind === "permission" ? [wait.tool, wait.summary].filter(Boolean).join(" · ") : wait.summary;
  return (
    // the button is the line's for the keyboard; its click reaches the line
    <div
      className={`thread-waiting is-${wait.kind} ${onOpen ? "is-openable" : ""}`}
      data-testid="waiting-line"
      onClick={onOpen}
    >
      <span className="thread-line-icon">
        <Icon size={15} aria-hidden />
      </span>
      <span className="thread-waiting-label">{label}</span>
      {detail ? (
        <span className="thread-waiting-detail truncate" title={detail}>
          {detail}
        </span>
      ) : null}
      {onOpen ? (
        <button type="button" className="chrome-button">
          Open the terminal
        </button>
      ) : (
        <span className="thread-waiting-where">Answer it in the terminal where {name} runs</span>
      )}
    </div>
  );
}

/** How a turn that ended without a reply ended, in a sentence, or null
 *  while it goes on. A failed turn's reply is its error, which the
 *  sentence ends with. */
export function turnEndText(turn: SessionTurn, name: string): string | null {
  if (!turn.ended_at) return null;
  const took = lasted(Date.parse(turn.ended_at) - Date.parse(turn.started_at));
  switch (turn.end_kind) {
    // the person pressed Esc, or declined a permission, which agents
    // report the same way
    case "interrupted":
      return `${name} stopped after ${took}`;
    case "failed":
      return turn.reply ? `${name}'s turn failed after ${took}: ${turn.reply}` : `${name}'s turn failed after ${took}`;
    case "ended":
      return `The session ended during ${name}'s turn, after ${took}`;
    default:
      return `${name} finished the turn in ${took}`;
  }
}

const TURN_END_ICONS = { interrupted: CircleSlash, failed: CircleX, ended: Power } as const;

/** A turn: what the person asked and what the agent replied. */
export const TurnEntry = memo(function TurnEntry({
  turn,
  part,
  agent,
  from,
}: {
  turn: SessionTurn;
  /** the prompt, where the turn started, or its reply or how it ended */
  part: "prompt" | "end";
  agent: string | null;
  /** the session of the agent that gave the prompt, for the first task of
   *  a session an agent started */
  from?: Run["parent"];
}) {
  const name = agentOf(agent)?.label ?? agent ?? "The agent";
  const took = turn.ended_at ? lasted(Date.parse(turn.ended_at) - Date.parse(turn.started_at)) : null;
  const interrupted = turn.end_kind === "interrupted";
  // a failed turn's reply is the agent's error, not a message of its own
  const failed = turn.end_kind === "failed";
  // how the turn ended, and how long it took
  const ends = [interrupted ? "Interrupted" : turn.ended_at ? null : "Working", took].filter(Boolean).join(" · ");
  return (
    <div className="thread-turn" data-testid="turn">
      {part === "prompt" && turn.prompt !== null ? (
        // what the person asked, on the right, as their messages are
        <div
          className={`thread-turn-prompt ${from ? "is-from-agent" : ""}`}
          aria-label={from ? "Asked by another agent" : "You asked"}
          title={stamp(turn.started_at)}
        >
          {from ? <FromSession from={from} /> : null}
          <div className="thread-message-row">
            <div className="thread-message-bubble">
              <Excerpt text={turn.prompt} cut={turn.prompt_cut} />
            </div>
            {from ? <FromAvatar agent={from.agent} /> : null}
          </div>
        </div>
      ) : null}
      {part === "end" && turn.reply !== null && !failed ? (
        // what the agent replied, under its icon, as its other messages are
        <div className="thread-note thread-turn-reply msg" data-testid="turn-reply">
          <span className="msg-avatar">
            <AgentIcon requestedBy={agent} size={14} />
          </span>
          <div className="msg-col">
            <div className="msg-meta">
              <span className="text">{name}</span> replied
              {ends ? ` · ${ends}` : null}
            </div>
            <Folded cut={turn.reply_cut ? "reply" : undefined}>
              <MarkdownHtml text={turn.reply} mode="note" className="item-md thread-note-body" />
            </Folded>
          </div>
        </div>
      ) : null}
      {part === "end" && (turn.reply === null || failed) && turn.ended_at ? (
        // a turn with no reply kept, or one that failed, says how it ended
        // where the reply would be, as a line across the thread, since the
        // agent wrote nothing
        <TurnEndLine turn={turn} name={name} />
      ) : null}
    </div>
  );
});

/** A message the person queued in the agent's terminal while it worked
 *  on a turn: shown where it was queued, as their messages are. */
export const TurnQueuedEntry = memo(function TurnQueuedEntry({
  turn,
  queued,
}: {
  turn: SessionTurn;
  /** which of the turn's queued messages */
  queued: number;
}) {
  const shown = turn.queued?.[queued];
  if (!shown) return null;
  return (
    <div className="thread-turn" data-testid="turn-queued">
      <div className="thread-turn-prompt is-queued" aria-label="You queued" title={stamp(shown.at)}>
        <div className="thread-message-row">
          <div className="thread-message-bubble">
            <Excerpt text={shown.text} cut={shown.cut} />
          </div>
        </div>
        {shown.taken_at ? null : (
          // until the agent takes it, as a tool call finishes or the turn ends
          <span className="thread-message-state">
            <Hourglass size={12} aria-hidden />
            Queued in the terminal
          </span>
        )}
      </div>
    </div>
  );
});

/** A reply the agent gave before its turn went on, as when Claude Code
 *  replies again once a background job ends: shown where it came, as its
 *  own message. */
export const TurnReplyEntry = memo(function TurnReplyEntry({
  turn,
  reply,
  agent,
}: {
  turn: SessionTurn;
  /** which of the turn's replies */
  reply: number;
  agent: string | null;
}) {
  const shown = turn.replies?.[reply];
  if (!shown) return null;
  const name = agentOf(agent)?.label ?? agent ?? "The agent";
  return (
    <div className="thread-turn" data-testid="turn">
      <div className="thread-note thread-turn-reply msg" data-testid="turn-reply" title={stamp(shown.at)}>
        <span className="msg-avatar">
          <AgentIcon requestedBy={agent} size={14} />
        </span>
        <div className="msg-col">
          <div className="msg-meta">
            <span className="text">{name}</span> replied
          </div>
          <Folded cut={shown.cut ? "reply" : undefined}>
            <MarkdownHtml text={shown.text} mode="note" className="item-md thread-note-body" />
          </Folded>
        </div>
      </div>
    </div>
  );
});

const DELEGATED_TEXT = { started: "Started", sent: "Message to", stopped: "Stopped" } as const;

/** What the agent did, over the top right of the other agent's icon: a plus
 *  for a session it started, a speech bubble for a message, and a red
 *  square for a session it stopped. */
const DELEGATED_MARKS = {
  started: (
    <>
      <circle cx="6" cy="6" r="5.5" />
      <path className="is-cut" d="M6 3.4v5.2M3.4 6h5.2" />
    </>
  ),
  sent: (
    <path d="M2.2 1h7.600A1.7 1.7 0 0 1 11.5 2.700v4.300a1.7 1.7 0 0 1-1.7 1.700H6.400L3.2 11.500V8.700h-1A1.7 1.7 0 0 1 .5 7V2.700A1.7 1.7 0 0 1 2.2 1z" />
  ),
  stopped: <rect x="1.5" y="1.5" width="9" height="9" rx="2" />,
} as const;

/** A session the agent started or stopped, or a message it sent one or
 *  several: what it did and the session, which opens its thread, with the
 *  first task or the message on the same line. A click on the line shows
 *  the whole text under it, and every session a message went to. */
export const DelegatedLine = memo(function DelegatedLine({ delegation }: { delegation: Delegation }) {
  const { action, session, also = [], text } = delegation;
  const [open, setOpen] = useState(false);
  const what = action === "sent" ? "message" : "task";
  const link = (to: Delegation["session"]) => (
    <Link to={sessionPath(to)} className="thread-line-session" onClick={(e) => e.stopPropagation()}>
      {to.name ?? "a session"}
    </Link>
  );
  return (
    <div className={`thread-delegated is-${action} ${open ? "is-open" : ""}`} data-testid="thread-delegated">
      <div className={text ? "thread-delegated-line" : undefined} onClick={text ? () => setOpen(!open) : undefined}>
        <ThreadLine
          icon={
            <span className={`delegated-icon is-${action}`} aria-hidden>
              <AgentIcon requestedBy={session.agent} size={15} />
              <svg viewBox="0 0 12 12">{DELEGATED_MARKS[action]}</svg>
            </span>
          }
          at={delegation.at}
          after={
            text ? (
              // the line's click does the same, and reaches it from here
              <button
                type="button"
                className="thread-delegated-toggle"
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} the ${what}`}
              >
                <ChevronRight size={13} aria-hidden />
              </button>
            ) : null
          }
        >
          {DELEGATED_TEXT[action]}
          {link(session)}
          {also.length ? <span className="thread-delegated-also">and {also.length} more</span> : null}
          {text && !open ? (
            <span className="thread-line-excerpt">
              <MessageLine text={text} />
            </span>
          ) : null}
        </ThreadLine>
      </div>
      {text && open ? (
        <div className="thread-sent-text">
          {also.length ? (
            <div className="thread-sent-to">
              To
              {[session, ...also].map((to) => (
                <Link key={`${to.agent}/${to.id}`} to={sessionPath(to)}>
                  <AgentIcon requestedBy={to.agent} size={13} />
                  {to.name ?? "a session"}
                </Link>
              ))}
            </div>
          ) : null}
          <MessageText text={text} />
        </div>
      ) : null}
    </div>
  );
});

/** Where a run Pinrail started began or ended. */
export function runLineText(run: Run, ended: boolean): string {
  if (!ended) return run.kind === "resume" ? "Resumed in Pinrail" : "Started in Pinrail";
  switch (run.end_reason) {
    case "stopped":
      return run.stopped_by ? `Stopped by ${run.stopped_by.name ?? "another session"}` : "Stopped by you";
    case "host_lost":
      return "Stopped when Pinrail lost its terminal host";
    case "restart":
      return "Stopped when the computer restarted";
    case "start_failed":
      return "Could not be started";
    default:
      if (run.exit_code !== null) return `Exited with code ${run.exit_code}`;
      if (run.exit_signal !== null) return `Ended by signal ${run.exit_signal}`;
      return "Ended";
  }
}

/** The icon of a run's line, and its colour for a run that went wrong. */
export function runLineIcon(run: Run, ended: boolean): [LucideIcon, "warn" | "danger" | undefined] {
  if (!ended) return [Play, undefined];
  switch (run.end_reason) {
    case "stopped":
      return [Square, undefined];
    case "host_lost":
      return [Unplug, "warn"];
    case "restart":
      return [Power, undefined];
    case "start_failed":
      return [TriangleAlert, "danger"];
    default:
      if (run.exit_code !== null && run.exit_code !== 0) return [TriangleAlert, "warn"];
      if (run.exit_code === null && run.exit_signal !== null) return [Zap, "warn"];
      return [Square, undefined];
  }
}

/** How a turn that ended without a reply ended, as a line in the thread:
 *  an icon, a sentence, and when it ended. */
function TurnEndLine({ turn, name }: { turn: SessionTurn; name: string }) {
  const Icon = TURN_END_ICONS[turn.end_kind as keyof typeof TURN_END_ICONS] ?? CircleCheck;
  const tone = turn.end_kind === "interrupted" ? "warn" : turn.end_kind === "failed" ? "danger" : undefined;
  return (
    <ThreadLine
      icon={<Icon size={13} aria-hidden />}
      tone={tone}
      at={turn.ended_at}
      className={`thread-turn-end is-${turn.end_kind ?? "done"}`}
      data-testid="turn-state"
    >
      <span title={`Turn ${turn.turn}, from ${stamp(turn.started_at)} to ${stamp(turn.ended_at)}`}>
        {turnEndText(turn, name)}
      </span>
    </ThreadLine>
  );
}

/** Where a run Pinrail started began or ended. With `session`, the line
 *  also says when the session started, which it began. */
export const RunLine = memo(function RunLine({
  run,
  ended,
  session,
}: {
  run: Run;
  ended: boolean;
  /** when the session started, for its first run */
  session?: string;
}) {
  const at = ended ? run.ended_at! : run.started_at;
  const [Icon, tone] = runLineIcon(run, ended);
  return (
    <ThreadLine
      icon={<Icon size={13} aria-hidden />}
      tone={tone}
      start={!ended}
      at={session ?? at}
      when={session ? stamp(session) : undefined}
      data-testid="run-line"
    >
      {session && run.parent ? (
        <>
          Session started from <Link to={sessionPath(run.parent)}>{run.parent.name ?? "another session"}</Link>
        </>
      ) : session ? (
        "Session started in Pinrail"
      ) : (
        runLineText(run, ended)
      )}
    </ThreadLine>
  );
});
