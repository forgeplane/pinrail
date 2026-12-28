// The lines and messages of a session's thread: its statuses and stages,
// what its agent did to work items, its comments and notes, the cards of
// the reviews it sent, and the person's messages.

import {
  Activity,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  GitCommitHorizontal,
  Hourglass,
  TriangleAlert,
  Paperclip,
  RefreshCw,
  SendHorizontal,
  Star,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, type To } from "react-router";
import { api, errorMessage } from "../../api/client";
import type {
  ItemStatus,
  Review,
  SessionComment,
  SessionItemEvent,
  SessionMessage,
  SessionStatus,
} from "../../api/types";
import { copyText } from "../../lib/clipboard";
import { sameItems } from "../../lib/reuse";
import { age, stamp } from "../../lib/format";
import { useBusy } from "../../lib/useBusy";
import { useNow } from "../../lib/useNow";
import { type Entry, type FromSession, type Round } from "../../lib/sessions";
import { useToast } from "../../state/toasts";
import { ItemChip, ItemChips } from "../ItemChip";
import { ItemFileLink, Markdown, useFileUrl, useOpenItemFile } from "../ItemMarkdown";
import { ItemStatusIcon, STATUS_LABEL } from "../ItemStatusIcon";
import { AgentIcon } from "@pinrail/agent-icons";
import { OutcomeBadge, SummaryCounts } from "../Badges";
import { NoteFiles, filesOf, useNoteFileUrl, useSaveNoteFile } from "../NoteFiles";
import { ReviewIcon } from "../ReviewIcon";
import { Tooltip } from "../Tooltip";
import { MarkdownHtml } from "../MarkdownHtml";
import { attachedParts, waitsUntil } from "@pinrail/client";
import { AttachedBadges, AttachedText } from "./AttachedText";
import { Folded } from "./Folded";
import { MessageMarkdown } from "./MessageMarkdown";
import { sessionPath } from "../Thread";

/** How a status reads on its own: a step as it is, the start of a stage, which
 *  the title names, as Started, and the end as Finished with what it says. */
export function statusLine(status: SessionStatus): string {
  if (status.kind === "start") return "Started";
  if (status.kind === "done") return status.text ? `Finished: ${status.text}` : "Finished";
  return status.text;
}

/** Text the agent reported, with its links opened in the browser. */
export function Linked({ text }: { text: string }) {
  return <MarkdownHtml as="span" mode="links" text={text} />;
}

/** A line of the thread: an icon in the avatars' column, then what
 *  happened and when, on the messages' left edge. A line that begins
 *  something, such as a stage, draws a hairline to the thread's edge. */
export function ThreadLine({
  icon,
  tone,
  start = false,
  at,
  when,
  after,
  chips = false,
  onClick,
  className,
  children,
  ...rest
}: {
  icon: ReactNode;
  /** the colour of the icon and the label */
  tone?: "accent" | "ok" | "warn" | "danger";
  start?: boolean;
  /** when it happened, shown as an age with the full time in its tooltip */
  at?: string | null;
  /** the time as it reads, in place of the age */
  when?: string;
  /** what follows the time, such as a button */
  after?: ReactNode;
  /** the text holds item chips, which wrap under the words */
  chips?: boolean;
  onClick?: () => void;
  className?: string;
  children: ReactNode;
  id?: string;
  "data-testid"?: string;
}) {
  const classes = ["thread-line", start ? "is-start" : "", tone ? `is-${tone}` : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  const body = (
    <>
      <span className="thread-line-icon">{icon}</span>
      <span className={`thread-line-text ${chips ? "has-chips" : ""}`}>
        {children}
        {at ? (
          <span className="thread-line-time" title={stamp(at)}>
            {when ?? `${age(at)} ago`}
          </span>
        ) : null}
        {after}
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className={classes} onClick={onClick} {...rest}>
      {body}
    </button>
  ) : (
    <div className={classes} {...rest}>
      {body}
    </div>
  );
}

/** Statuses the agent reported in a row: the newest, and the earlier ones
 *  behind a button at the end of the newest. */
export const StatusGroup = memo(
  function StatusGroup({ statuses }: { statuses: SessionStatus[] }) {
    const [open, setOpen] = useState(false);
    const newest = statuses[statuses.length - 1];
    const earlier = statuses.length - 1;
    const shown = open ? statuses : [newest];
    return (
      <div className="thread-lines" data-testid="status-group">
        {shown.map((status) => (
          <ThreadLine
            key={status.id}
            icon={<Activity size={13} aria-hidden />}
            tone={status === newest ? "accent" : undefined}
            at={status.at}
            after={
              status === newest && earlier > 0 ? (
                <button
                  type="button"
                  className="thread-status-more"
                  aria-expanded={open}
                  onClick={() => setOpen((o) => !o)}
                >
                  {open ? "Show only the newest" : `${earlier} earlier`}
                </button>
              ) : null
            }
            data-testid="status"
          >
            <Linked text={status.text} />
          </ThreadLine>
        ))}
      </div>
    );
  },
  (a, b) => sameItems(a.statuses, b.statuses),
);

/** A starred review's mark at the end of its row in the details. */
export function StarMark({ review }: { review: Review }) {
  if (!review.starred) return null;
  return <Star size={12} className="thread-item-star" fill="currentColor" aria-label="Starred" role="img" />;
}

/** The agent saying it starts a stage, which it names. */
export const StartedLine = memo(function StartedLine({ status }: { status: SessionStatus }) {
  return (
    <ThreadLine
      icon={<GitCommitHorizontal size={13} aria-hidden />}
      tone="accent"
      start
      at={status.at}
      id={`status-${status.id}`}
      data-testid="started"
    >
      <span className="thread-line-label">Started:</span>{" "}
      <strong>
        <Linked text={status.text} />
      </strong>
    </ThreadLine>
  );
});

/** How tall a note is before it folds, about 12 lines. */
const NOTE_FOLDED = 230;

/** What the session's agent did to work items, as a line among its
 *  statuses: the verb, and the chip of each item it did it to. */
export const ItemEventLine = memo(
  function ItemEventLine({ events }: { events: SessionItemEvent[] }) {
    const event = events[events.length - 1];
    const a = (event.attrs ?? {}) as Record<string, unknown>;
    const to = a.to as ItemStatus | undefined;
    const did =
      event.kind === "created"
        ? "Added"
        : event.kind === "claimed"
          ? a.from
            ? "Took over"
            : "Started working on"
          : event.kind === "released"
            ? "Stopped working on"
            : to === "done"
              ? "Marked done"
              : to === "cancelled"
                ? "Cancelled"
                : to === "open"
                  ? "Opened again"
                  : `Set ${STATUS_LABEL[to ?? "open"].toLowerCase()}`;
    const icon: ItemStatus = event.kind === "claimed" ? "in_progress" : event.kind === "status" && to ? to : "open";
    return (
      <ThreadLine
        icon={<ItemStatusIcon status={icon} size={13} decorative />}
        at={event.at}
        chips
        className="thread-item-event"
        data-testid="item-event"
      >
        <span className="thread-item-event-did">{did}</span>
        {events.map((e) => (
          <ItemChip key={e.id} item={e.item} />
        ))}
      </ThreadLine>
    );
  },
  (a, b) => sameItems(a.events, b.events),
);

/** A comment the session's agent wrote on a work item: the item's chip,
 *  and the comment's Markdown as the item's panel shows it. */
export const CommentMessage = memo(function CommentMessage({ comment }: { comment: SessionComment }) {
  const fileUrl = useFileUrl(comment.item.key);
  const openFile = useOpenItemFile(comment.item.key, fileUrl);
  return (
    <div className="thread-note thread-comment msg" data-testid="thread-comment">
      <span className="msg-avatar">
        <AgentIcon requestedBy={comment.author} size={14} />
      </span>
      <div className="msg-col">
        <div className="msg-meta">
          <span className="text">{comment.author}</span> commented on <ItemChip item={comment.item} /> ·{" "}
          <span className="thread-age" title={stamp(comment.created_at)}>
            {age(comment.created_at)} ago
          </span>
        </div>
        <Markdown
          text={comment.body}
          files={comment.files}
          fileUrl={fileUrl}
          onOpenFile={(name) => void openFile(name)}
        />
        {comment.files.length ? (
          <ul className="item-files">
            {comment.files.map((f) => (
              <li key={f.name}>
                <ItemFileLink name={f.name} fileUrl={fileUrl} onOpen={(name) => void openFile(name)}>
                  <Paperclip size={12} /> {f.name}
                </ItemFileLink>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
});

/** A note the agent sent: a message under the agent's icon, as a question
 *  is, with its Markdown folded when long and its files under it. Its links
 *  open in the browser, and a link to one of its files saves it. */
export const NoteMessage = memo(function NoteMessage({
  status,
  agent,
  session,
}: {
  status: SessionStatus;
  agent: string | null;
  session: string | null;
}) {
  const files = filesOf(status);
  const note = useMemo(
    () => (agent && session ? { agent, session, status: status.id } : null),
    [agent, session, status.id],
  );
  const url = useNoteFileUrl(note);
  const save = useSaveNoteFile(note, url);
  // only an image the note carries shows in place
  const imageUrl = useCallback(
    (name: string) => (files.some((f) => f.name === name && f.media_type.startsWith("image/")) ? url(name) : null),
    [files, url],
  );
  const body = useRef<HTMLElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  // measured again as its images load
  const measure = useCallback(() => setLong((body.current?.scrollHeight ?? 0) > NOTE_FOLDED + 40), []);
  useLayoutEffect(measure, [status.text, imageUrl, measure]);
  return (
    <div className="thread-note msg" data-testid="note">
      <span className="msg-avatar">
        <AgentIcon requestedBy={agent} size={14} />
      </span>
      <div className="msg-col">
        <div className="msg-meta">
          <span className="text">{agent ?? "The agent"}</span> wrote ·{" "}
          <span className="thread-age" title={stamp(status.at)}>
            {age(status.at)} ago
          </span>
          {files.length ? (
            <span className="note-file-count">
              <Paperclip size={12} aria-hidden /> {files.length} file{files.length === 1 ? "" : "s"}
            </span>
          ) : null}
        </div>
        <MarkdownHtml
          ref={body}
          mode="note"
          text={status.text}
          imageUrl={imageUrl}
          className={`thread-note-body ${long && !open ? "is-folded" : ""}`}
          style={long && !open ? { maxHeight: NOTE_FOLDED } : undefined}
          onLoadCapture={measure}
          onAttachment={(file) => void save(file)}
        />
        {long ? (
          <button type="button" className="thread-note-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Show less" : "Show more"}
          </button>
        ) : null}
        <NoteFiles files={files} url={url} onSave={(name) => void save(name)} />
      </div>
    </div>
  );
});

/** The agent saying it has finished, with what it finished with. */
export const FinishedLine = memo(function FinishedLine({ status }: { status: SessionStatus }) {
  return (
    <ThreadLine icon={<CheckCircle2 size={13} aria-hidden />} tone="ok" at={status.at} data-testid="finished">
      <span className="thread-line-label">Finished{status.text ? ":" : ""}</span>
      {status.text ? (
        <>
          {" "}
          <strong>
            <Linked text={status.text} />
          </strong>
        </>
      ) : null}
    </ThreadLine>
  );
});

type CardProps = {
  review: Review;
  round?: Round;
  to: To;
  state?: FromSession;
  /** shown in the panel beside the thread */
  open: boolean;
  /** a click on the card, with its review's id */
  onClick: (event: React.MouseEvent, id: string) => void;
};

/** Whether a card would draw the same: its link may be a new object of the
 *  same place, and its round a new object of the same numbers. */
const sameCard = (a: CardProps, b: CardProps) =>
  a.review === b.review &&
  a.open === b.open &&
  a.state === b.state &&
  a.onClick === b.onClick &&
  a.round?.n === b.round?.n &&
  a.round?.of === b.round?.of &&
  (a.to === b.to || JSON.stringify(a.to) === JSON.stringify(b.to));

/** A review the session sent, by its newest round, which opens it. */
export const ReviewCard = memo(function ReviewCard({ review, round, to, state, open, onClick }: CardProps) {
  return (
    <Link
      to={to}
      state={state}
      onClick={(event) => onClick(event, review.id)}
      id={`review-${review.id}`}
      className={`thread-card ${open ? "is-open" : ""}`}
      aria-current={open ? "true" : undefined}
      data-testid="thread-review"
    >
      <ReviewIcon review={review} size={16} />
      <span className="thread-card-text">
        <span className="thread-card-title truncate">{review.title}</span>
        <span className="thread-card-meta truncate faint" title={stamp(review.created_at)}>
          Review · {review.plugin}
          {round ? ` · round ${round.n} of ${round.of}` : ""} · {age(review.created_at)} ago
        </span>
        {review.items?.length ? (
          <span className="thread-card-items">
            <ItemChips items={review.items} max={3} />
          </span>
        ) : null}
        {/* under the title, where many counts cannot squeeze it */}
        <SummaryCounts summary={review.status === "pending" ? review.summary : review.decision?.summary} />
      </span>
      <OutcomeBadge review={review} />
    </Link>
  );
}, sameCard);

/** How long a card stays highlighted after a line leads to it. */
const FLASH_MS = 1600;

/** Scrolls to a review's card and highlights it. */
function showCard(id: string, onOpen?: (id: string) => void) {
  const el = document.getElementById(`review-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  // an attribute, because opening the review sets the card's class
  delete el.dataset.flashed;
  void el.offsetWidth; // restart the highlight when clicked again
  el.dataset.flashed = "true";
  window.setTimeout(() => delete el.dataset.flashed, FLASH_MS);
  onOpen?.(id);
}

/** Where the agent sent a later round of a review shown further up: a quiet
 *  line that scrolls to the review's card, and opens the review in the
 *  panel beside the thread when reviews open there. */
export const RevisedLine = memo(function RevisedLine({
  entry,
  onOpen,
}: {
  entry: Extract<Entry, { kind: "revised" }>;
  /** opens the review, by its id, in the panel beside the thread */
  onOpen?: (id: string) => void;
}) {
  const { review, round, card } = entry;
  const waiting = card.status === "pending" && review === card;
  return (
    <ThreadLine
      icon={<RefreshCw size={13} aria-hidden />}
      tone="accent"
      at={review.created_at}
      onClick={() => showCard(card.id, onOpen)}
      after={
        <>
          {waiting ? <span className="thread-revised-waiting">Waiting for you</span> : null}
          <ArrowUp size={12} className="thread-revised-up" aria-hidden />
        </>
      }
      data-testid="revised"
    >
      Revised <strong>{review.title}</strong>
      {round ? ` · round ${round}` : ""}
    </ThreadLine>
  );
});

/** Where the agent withdrew a review shown further up, and why. */
export const WithdrawnLine = memo(function WithdrawnLine({
  entry,
  onOpen,
}: {
  entry: Extract<Entry, { kind: "withdrawn" }>;
  /** opens the review, by its id, in the panel beside the thread */
  onOpen?: (id: string) => void;
}) {
  const { review, card } = entry;
  const at = review.withdrawn_at!;
  const said = `${review.withdrawn_by ?? "The agent"} withdrew`;
  return (
    <ThreadLine
      icon={<Undo2 size={13} aria-hidden />}
      at={at}
      onClick={() => showCard(card.id, onOpen)}
      after={<ArrowUp size={12} className="thread-revised-up" aria-hidden />}
      data-testid="withdrawn"
    >
      {said} <strong>{review.title}</strong>
      {review.withdrawn_reason ? `: ${review.withdrawn_reason}` : ""}
    </ThreadLine>
  );
});

/** A message the person sent the agent, on the right, with whether the
 *  agent has received it; one still queued can be deleted. */
/** The session of the agent that sent a message or a first task, above it,
 *  linked to that session. */
export function FromSession({ from }: { from: { agent: string; id: string; name?: string | null } }) {
  return (
    <span className="thread-message-from">
      From <Link to={sessionPath(from)}>{from.name ?? "another session"}</Link>
    </span>
  );
}

/** The icon of the agent that sent a message, beside it, where the
 *  person's messages have none. */
export function FromAvatar({ agent }: { agent: string }) {
  return (
    <span className="msg-avatar thread-message-avatar">
      <AgentIcon requestedBy={agent} size={14} />
    </span>
  );
}

export const MessageBubble = memo(function MessageBubble({
  message,
  session,
  onDeleted,
}: {
  message: SessionMessage;
  session: { agent: string; id: string };
  onDeleted: () => void;
}) {
  const toast = useToast();
  const state = message.state ?? (message.delivered_at ? "delivered" : "queued");
  // a message nothing has handed to the agent, or one the agent may not
  // have received, can be taken back
  const deletable = state === "queued" || state === "unconfirmed";
  const { isBusy, run } = useBusy();
  const remove = () =>
    run("delete", async () => {
      try {
        await api.deleteMessage(session.agent, session.id, message.id);
      } catch (e) {
        toast(errorMessage(e, "The message was not deleted."));
      }
      onDeleted();
    });
  const retry = () =>
    run("type", async () => {
      try {
        await api.typeMessage(session.agent, session.id, message.id);
      } catch (e) {
        toast(errorMessage(e, "The message was not typed."));
      }
    });
  const copy = async () => {
    try {
      await copyText(message.text);
      toast("Copied the message.");
    } catch {
      toast("The message was not copied.");
    }
  };
  const { icon, text, warn } = messageState(message, state);
  return (
    <div
      className={`thread-message ${
        state === "delivered" ? "is-delivered" : state === "queued" || state === "claimed" ? "is-queued" : "is-typed"
      }`}
      id={`message-${message.id}`}
      data-testid="message"
    >
      {message.from ? <FromSession from={message.from} /> : null}
      <div className="thread-message-row">
        {deletable ? (
          <Tooltip label="Delete the message" side="top">
            <button
              type="button"
              className="thread-message-delete"
              aria-label="Delete the message"
              disabled={isBusy("delete")}
              onClick={() => void remove()}
            >
              <Trash2 size={14} />
            </button>
          </Tooltip>
        ) : null}
        <div className="thread-message-bubble" title={`Sent ${stamp(message.sent_at)}`}>
          <AttachedText text={message.text} />
        </div>
        {message.from ? <FromAvatar agent={message.from.agent} /> : null}
      </div>
      <span
        className={`thread-message-state ${warn ? "is-warning" : ""}`}
        data-testid="message-state"
        title={message.delivered_at ? `Delivered ${stamp(message.delivered_at)}` : undefined}
      >
        {icon}
        {text}
      </span>
      {state === "unconfirmed" ? (
        <span className="thread-message-actions">
          <button type="button" disabled={isBusy("type")} onClick={() => void retry()}>
            <RefreshCw size={12} aria-hidden /> Retry
          </button>
          <button type="button" onClick={() => void copy()}>
            <Copy size={12} aria-hidden /> Copy
          </button>
        </span>
      ) : null}
    </div>
  );
});

/** A waiting message's text on its line, with how many files it carries
 *  in place of their paths. */
function QueuedText({ text }: { text: string }) {
  const parts = attachedParts(text);
  const files = parts.files.length;
  return (
    <span className="message-queue-text">
      <MessageMarkdown text={parts.text} inline />
      {files ? (
        <span className="message-queue-files" aria-label={files === 1 ? "1 file" : `${files} files`}>
          <Paperclip size={12} aria-hidden />
          {files}
        </span>
      ) : null}
    </span>
  );
}

/** A waiting message opened from its line, whole. A click on it closes it,
 *  unless the click follows a link, presses a button or ends a selection. */
function QueuedMessage({ message, onClose }: { message: SessionMessage; onClose: () => void }) {
  const parts = attachedParts(message.text);
  return (
    <div
      className="message-queue-open"
      data-testid="waiting-message-open"
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("a, button")) return;
        if (window.getSelection()?.isCollapsed === false) return;
        onClose();
      }}
    >
      <MessageMarkdown text={parts.text} keepLines={!message.from} />
      <AttachedBadges files={parts.files} images={parts.images} />
    </div>
  );
}

/** The messages the agent has not received yet, oldest first, a line each
 *  at the top of the message box: what it says, which a click opens whole,
 *  its state in its tooltip,
 *  and Delete while it is queued or unconfirmed, Type now once it has
 *  waited a minute for the agent to start, or Retry and Copy when it was
 *  typed with no confirmation. The thread shows a message once the agent receives it. */
export function MessageQueue(props: QueueProps) {
  // with no message, nothing ticks
  return props.messages.length ? <Queue {...props} /> : null;
}

interface QueueProps {
  messages: SessionMessage[];
  session: { agent: string; id: string };
  onChanged: () => void;
}

function Queue({ messages, session, onChanged }: QueueProps) {
  const toast = useToast();
  const now = useNow(5_000);
  const { isBusy, run } = useBusy();
  const [opened, setOpened] = useState<ReadonlySet<SessionMessage["id"]>>(new Set());
  const toggle = (id: SessionMessage["id"]) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const remove = (message: SessionMessage) =>
    run(`delete:${message.id}`, async () => {
      try {
        await api.deleteMessage(session.agent, session.id, message.id);
      } catch (e) {
        toast(errorMessage(e, "The message was not deleted."));
      }
      onChanged();
    });
  const retry = (message: SessionMessage) =>
    run(`type:${message.id}`, async () => {
      try {
        await api.typeMessage(session.agent, session.id, message.id);
      } catch (e) {
        toast(errorMessage(e, "The message was not typed."));
      }
    });
  const copy = async (message: SessionMessage) => {
    try {
      await copyText(message.text);
      toast("Copied the message.");
    } catch {
      toast("The message was not copied.");
    }
  };
  return (
    <ul className="message-queue" aria-label="Messages waiting for the agent">
      {messages.map((message) => {
        const state = message.state ?? "queued";
        const { icon, text, warn } = messageState(message, state);
        const open = opened.has(message.id);
        return (
          <li
            key={message.id}
            className={`message-queue-line ${warn ? "is-warning" : ""} ${open ? "is-open" : ""}`}
            data-testid="waiting-message"
          >
            <Tooltip
              side="top"
              label={
                <span className="message-queue-tip">
                  {open ? null : (
                    <Folded button={false}>
                      <MessageMarkdown text={attachedParts(message.text).text} keepLines={!message.from} inTooltip />
                    </Folded>
                  )}
                  <span className={`message-queue-tip-state ${warn ? "is-warning" : ""}`}>
                    {icon}
                    {text}
                  </span>
                </span>
              }
            >
              <button
                type="button"
                className="message-queue-body"
                aria-expanded={open}
                aria-label={open ? "Close the message" : undefined}
                onClick={() => toggle(message.id)}
              >
                <span className="message-queue-icon" aria-hidden>
                  {icon}
                </span>
                {open ? null : <QueuedText text={message.text} />}
                <span className="visually-hidden" data-testid="message-state">
                  {text}
                </span>
              </button>
            </Tooltip>
            {open ? <QueuedMessage message={message} onClose={() => toggle(message.id)} /> : null}
            <span className="message-queue-when" data-testid="message-when">
              {waitsUntil(message)}
            </span>
            {state === "unconfirmed" ? (
              <>
                <button
                  type="button"
                  className="message-queue-action"
                  disabled={isBusy(`type:${message.id}`)}
                  onClick={() => void retry(message)}
                >
                  <RefreshCw size={12} aria-hidden /> Retry
                </button>
                <button type="button" className="message-queue-action" onClick={() => void copy(message)}>
                  <Copy size={12} aria-hidden /> Copy
                </button>
              </>
            ) : null}
            {state === "queued" &&
            message.held === "starting" &&
            now - new Date(message.sent_at).getTime() >= START_WAIT_MS ? (
              <button
                type="button"
                className="message-queue-action"
                disabled={isBusy(`type:${message.id}`)}
                onClick={() => void retry(message)}
              >
                <SendHorizontal size={12} aria-hidden /> Type now
              </button>
            ) : null}
            {state === "queued" || state === "unconfirmed" ? (
              <Tooltip
                label={
                  state === "queued"
                    ? "Delete it: the agent has not received it yet"
                    : "Delete it: Pinrail could not confirm that the agent received it"
                }
                side="top"
              >
                <button
                  type="button"
                  className="message-queue-delete"
                  aria-label="Delete the message"
                  disabled={isBusy(`delete:${message.id}`)}
                  onClick={() => void remove(message)}
                >
                  <X size={12} />
                </button>
              </Tooltip>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** How long a message waits for the agent to start before the person can
 *  type it. */
const START_WAIT_MS = 60_000;

/** What a message's state line says, with its icon, and whether it warns. */
function messageState(
  message: SessionMessage,
  state: NonNullable<SessionMessage["state"]>,
): { icon: React.ReactNode; text: string; warn?: boolean } {
  const clock = <Clock size={12} aria-hidden />;
  switch (state) {
    case "delivered":
      return { icon: <Check size={12} aria-hidden />, text: `Delivered ${age(message.delivered_at!)} ago` };
    case "typing":
      return { icon: <Hourglass size={12} aria-hidden />, text: "Typed into the terminal" };
    case "typed":
      return { icon: <Check size={12} aria-hidden />, text: "Typed into the terminal. The agent cannot confirm it." };
    case "unconfirmed":
      return {
        icon: <TriangleAlert size={12} aria-hidden />,
        text: "Not confirmed. The agent may not have received this message.",
        warn: true,
      };
    case "claimed":
      return { icon: clock, text: "Being handed to the agent" };
    default:
      switch (message.held) {
        case "starting":
          return {
            icon: clock,
            text: "Waits for the agent to start. It is typed into the agent's terminal once the agent is idle.",
          };
        case "working":
          return {
            icon: clock,
            text: "Queued while the agent works. It is sent as your prompt when the agent finishes its turn.",
          };
        case "needs_input":
          return {
            icon: clock,
            text: "The agent is waiting for an answer in its terminal. Your message is sent when it is idle again.",
          };
        case "not_foreground":
          return { icon: clock, text: "Waits until the agent holds its terminal again" };
        default:
          return message.route === "type"
            ? { icon: clock, text: "Queued. It is typed into the agent's terminal once the agent is idle." }
            : { icon: clock, text: "Queued. The agent receives it with its next status." };
      }
  }
}
