// A session in the side panel: its name and state, its thread, and the
// field to message its agent. A question or review waiting on the person
// opens in the app.

import { AgentIcon } from "@pinrail/agent-icons";
import {
  api,
  errorMessage,
  messageState,
  runtime,
  sessionLabel,
  entryKey,
  timeline,
  waitsOnAgent,
  withoutAttachments,
  splitPicks,
  type PickRef,
  type SentPick,
  type Session,
  type SessionMessage,
  type SessionStatus,
  type ThreadEntry as Entry,
} from "@pinrail/client";
import { itemPrefixesVersion, onItemPrefixes, renderAs } from "@pinrail/markdown";
import { PickText } from "@pinrail/thread";
import {
  ArrowLeft,
  Check,
  Crosshair,
  ExternalLink,
  ListPlus,
  MessagesSquare,
  Play,
  Square,
  SquareTerminal,
  TriangleAlert,
  GitBranch,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { PICK_NUMBER_FROM } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { sessionTip, sessionWhere } from "./model";
import { AddItem } from "./AddItem";
import { batchStore, useBatch } from "./batch";
import { Composer, type ComposerHandle } from "./Composer";
import { MessageQueue } from "./MessageQueue";
import { followMarkdownLink } from "./markdown";
import { SessionTerminal, useLiveRun } from "./SessionTerminal";
import { allowCapture } from "./sendPicks";
import { sendComposed } from "./sendComposed";
import { QuestionCard } from "./QuestionCard";
import { ReviewBanner } from "./ReviewBanner";
import { PicksView } from "./PicksView";
import { SentPill } from "./SentPill";
import { SentPillContext, batchesOf, useSentPicks, type PickBatch, type PillContext } from "./sentPicks";
import { AgentTabs } from "./AgentTabs";
import { ShareTab } from "./ShareTab";
import { AppLink } from "./AppLink";
import { dropDrafts, useDrafts } from "./Record";
import { useActiveTab, useReportActiveTab } from "./useTab";

type Detail = Awaited<ReturnType<typeof api.session>>;

type View = "terminal" | "thread" | "picks";

/** The pill of a pick sent before, as its message showed it. */
function replyRef(pick: SentPick, batches: PickBatch[]): PickRef {
  const message = batches.find((b) => b.batch === pick.batch)?.message;
  const shown = message
    ? splitPicks(message.text).find(
        (part): part is PickRef => typeof part !== "string" && !part.recording && part.number === pick.number,
      )
    : undefined;
  const selector = pick.selector ?? "region";
  return {
    number: pick.number,
    label: shown?.label ?? selector.split(">").pop()!.trim(),
    selector: shown?.selector ?? selector,
    url: shown?.url ?? pick.page?.url,
    tab: shown?.tab ?? pick.tab_id,
  };
}

const VIEW_LABEL: Record<View, string> = { terminal: "Terminal", thread: "Thread", picks: "Picks" };

/** How many entries of the thread the panel shows, the latest. */
const SHOWN = 60;

export function SessionView({
  session,
  summary,
  changes,
  canAttach,
  canAnswer,
  canRun,
  canAddItems,
  started = false,
  onBack,
  onLost,
}: {
  session: SessionRef;
  /** whether the panel has just started the session, whose terminal then fits the panel */
  started?: boolean;
  summary: Session | undefined;
  /** goes up with each change the app announces, which loads the thread again */
  changes: number;
  /** whether this browser may show the agent's terminal */
  canAttach: boolean;
  /** whether this browser may answer the agent's questions */
  canAnswer: boolean;
  /** whether this browser may start, resume and stop the agent */
  canRun: boolean;
  /** whether this browser may add work items */
  canAddItems: boolean;
  onBack: () => void;
  onLost: (error: unknown) => boolean;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  /** goes up when the panel itself changed the session, as by an answer */
  const [reloads, setReloads] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const composer = useRef<ComposerHandle>(null);
  const [notice, setNotice] = useState<{ text: string; action?: { label: string; run: () => void } } | null>(null);
  const [sending, setSending] = useState(false);
  const batch = useBatch();
  const drafts = useDrafts();
  /** the last picks went without a screenshot, for want of the permission */
  const [capture, setCapture] = useState(false);
  /** goes up with each batch sent, which loads the sent picks again */
  const [sentBatches, setSentBatches] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const activeTab = useActiveTab();
  useReportActiveTab(activeTab);
  const run = useLiveRun(session, changes);
  const terminal = canAttach ? (run?.terminal ?? null) : null;
  const [view, setView] = useState<View>(() => {
    const asked = new URLSearchParams(location.hash.slice(1)).get("view");
    return asked === "thread" || asked === "picks" ? asked : "terminal";
  });
  const sentPicks = useSentPicks(session, changes + sentBatches);
  // pick numbers count across the session: new picks number on from its
  // next, and a batch numbered for another session moves up past it
  const { next } = sentPicks;
  useEffect(() => {
    if (next !== null) void chrome.storage.session.set({ [PICK_NUMBER_FROM]: next });
  }, [next]);
  const shift = next !== null && batch.length ? Math.max(0, next - Math.min(...batch.map((b) => b.number))) : 0;
  const [highlight, setHighlight] = useState<string | null>(null);
  const views: View[] = [
    ...(terminal ? ["terminal" as const] : []),
    "thread",
    ...(sentPicks.picks.length ? ["picks" as const] : []),
  ];
  const showing: View = views.includes(view) ? view : terminal ? "terminal" : "thread";
  const inTab = location.hash.includes("session=");
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const [acting, setActing] = useState(false);
  const shown_ = detail?.session ?? summary;
  const resumable = canRun && !run && !!shown_?.resume?.resume;
  const act = (work: () => Promise<unknown>, failed: string) => {
    setActing(true);
    work().then(
      () => {
        setActing(false);
        setReloads((n) => n + 1);
      },
      (e: unknown) => {
        setActing(false);
        if (!onLost(e)) setError(errorMessage(e, failed));
      },
    );
  };
  const size = { cols: 100, rows: 30 };

  useEffect(() => {
    let gone = false;
    api.session(session.agent, session.id).then(
      (d) => {
        if (gone) return;
        setDetail(d);
        setError(null);
      },
      (e: unknown) => {
        if (!gone && !onLost(e)) setError(errorMessage(e, "The session could not be loaded."));
      },
    );
    return () => {
      gone = true;
    };
  }, [session.agent, session.id, changes, reloads, onLost]);

  // the thread as the app builds it, and the messages that still wait on
  // the agent, above the message box
  const entries = detail
    ? timeline(detail.items, detail.statuses, detail.messages, [], [], detail.turns ?? []).slice(-SHOWN)
    : [];
  const queued = detail ? detail.messages.filter(waitsOnAgent) : [];
  // the thread opens at its newest entry, also when it is switched to from
  // the terminal, since a hidden thread does not scroll
  const threadShown = !terminal || view === "thread";
  useEffect(() => {
    if (!threadShown) return;
    // a block, since newer browsers answer scrollIntoView with a promise,
    // which React would take for the effect's cleanup
    void end.current?.scrollIntoView({ block: "end" });
  }, [entries.length, threadShown]);

  const send = () => {
    // the text with the picks in it, as their tags
    const message = composer.current?.message() ?? text.trim();
    if ((!message && !batch.length) || sending) return;
    setSending(true);
    const browserTab = activeTab?.origin ? activeTab.id : undefined;
    sendComposed(session, message, batch, browserTab, shift).then(
      ({ sent, shot }) => {
        if (shot !== null) {
          setCapture(shot === "needs-permission");
          setSentBatches((n) => n + 1);
        }
        setSending(false);
        composer.current?.clear();
        setDetail((d) => (d ? { ...d, messages: [...d.messages, sent] } : d));
      },
      (e: unknown) => {
        setSending(false);
        if (!onLost(e)) setError(errorMessage(e, "The message could not be sent."));
      },
    );
  };

  const batches = useMemo(() => batchesOf(sentPicks.picks, detail?.messages ?? []), [sentPicks.picks, detail]);
  const { base, checkSoon } = sentPicks;
  const pills = useMemo<PillContext>(() => {
    const byNumber = new Map(sentPicks.picks.map((p) => [p.number, p]));
    return {
      pickOf: (number) => byNumber.get(number),
      base,
      session,
      open: (pick) => {
        setHighlight(pick.id);
        setView("picks");
      },
      checkSoon,
    };
  }, [sentPicks.picks, base, session, checkSoon]);
  // the picks are checked again when their tab opens, at most once a minute
  useEffect(() => {
    if (showing === "picks") checkSoon();
  }, [showing, checkSoon]);

  const shown = detail?.session ?? summary;
  const where = shown ? sessionWhere(shown) : null;
  return (
    <SentPillContext.Provider value={pills}>
      <div className="session-view">
        <div className="session-head">
          <button type="button" className="icon-button" onClick={onBack} aria-label="All sessions" title="All sessions">
            <ArrowLeft size={15} />
          </button>
          {shown ? (
            <span className="session-avatar">
              <AgentIcon requestedBy={shown.agent} size={16} />
            </span>
          ) : null}
          <div className="session-text">
            <h2 className="session-name" title={shown ? sessionTip(shown) : undefined}>
              {shown ? sessionLabel(shown) : "Session"}
            </h2>
            <span className="session-line">
              {where?.place}
              {where?.branch ? (
                <>
                  {where.place ? <span className="session-sep"> · </span> : null}
                  <GitBranch size={10} aria-hidden />
                  <span className="session-branch">{where.branch}</span>
                </>
              ) : null}
            </span>
          </div>
          {resumable ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Resume"
              title="Resume the agent"
              disabled={acting}
              onClick={() =>
                act(
                  () => runtime.resume(session, { ...size, local_id: crypto.randomUUID() }),
                  "The agent could not be resumed.",
                )
              }
            >
              <Play size={15} />
            </button>
          ) : null}
          {canRun && run ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Stop"
              title="Stop the agent"
              disabled={acting}
              onClick={() => act(() => runtime.stop(run.id), "The agent could not be stopped.")}
            >
              <Square size={14} />
            </button>
          ) : null}
          {canAddItems && shown_?.repo ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Add work item"
              title={`Add a work item to ${shown_.repo}`}
              onClick={() => setAdding(true)}
            >
              <ListPlus size={15} />
            </button>
          ) : null}
          {terminal && !inTab ? (
            <button
              type="button"
              className="icon-button"
              aria-label="Open in tab"
              title="Open in a tab, at a tab's width"
              onClick={() =>
                void chrome.tabs.create({
                  url: chrome.runtime.getURL(`panel.html#session=${session.agent}/${session.id}&view=${showing}`),
                })
              }
            >
              <ExternalLink size={14} />
            </button>
          ) : null}
          {views.length > 1 ? (
            <div className="switch" role="tablist" aria-label="View">
              {views.map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={showing === v}
                  title={VIEW_LABEL[v]}
                  className={showing === v ? "is-on" : ""}
                  onClick={() => setView(v)}
                >
                  {v === "terminal" ? (
                    <SquareTerminal size={14} />
                  ) : v === "thread" ? (
                    <MessagesSquare size={14} />
                  ) : (
                    <>
                      <Crosshair size={14} />
                      <span className="switch-count" aria-hidden>
                        {sentPicks.picks.length}
                      </span>
                    </>
                  )}
                  <span className="sr-only">{VIEW_LABEL[v]}</span>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        {adding && shown_?.repo ? (
          <AddItem
            repo={shown_.repo}
            onDone={(key) => {
              setAdding(false);
              setAdded(key);
            }}
          />
        ) : null}
        {added ? (
          <p className="notice" role="status">
            <Check size={14} />
            <span>Added {added}.</span>
          </p>
        ) : null}
        {detail ? (
          <ReviewBanner
            reviews={detail.items}
            canAnswer={canAnswer}
            onAnswer={(review) => {
              setView("thread");
              // the thread shows once the view switched
              requestAnimationFrame(() =>
                document
                  .getElementById(`question-${review.id}`)
                  ?.scrollIntoView({ block: "center", behavior: "smooth" }),
              );
            }}
          />
        ) : null}
        <ShareTab session={session} name={shown ? sessionLabel(shown) : "this session"} tab={activeTab} />
        <AgentTabs session={session} tab={activeTab} />
        {terminal && showing === "terminal" ? <SessionTerminal terminal={terminal} takeControl={started} /> : null}
        {showing === "picks" ? (
          <PicksView
            session={session}
            batches={batches}
            base={sentPicks.base}
            checking={sentPicks.checking}
            note={sentPicks.note}
            onCheck={() => void sentPicks.checkAgain()}
            onAllowed={() => sentPicks.setNote(null)}
            highlight={highlight}
            onReply={(pick) => composer.current?.reply(replyRef(pick, batches))}
          />
        ) : null}
        <div className="thread" aria-label="Thread" hidden={showing !== "thread"}>
          {detail === null && !error ? <p className="muted">Loading the thread…</p> : null}
          {detail && entries.length === 0 ? <p className="muted">Nothing in this session yet.</p> : null}
          {entries.map((entry) => (
            <ThreadEntry
              key={entryKey(entry)}
              entry={entry}
              canAnswer={canAnswer}
              onAnswered={() => setReloads((n) => n + 1)}
            />
          ))}
          <div ref={end} />
        </div>
        {error ? (
          <p className="notice notice-danger" role="alert">
            <TriangleAlert size={14} />
            <span>{error}</span>
          </p>
        ) : null}
        {capture ? (
          <p className="notice notice-warning" role="status">
            <TriangleAlert size={14} />
            <span>
              The picks went without a screenshot: Chrome lets Pinrail capture a tab only with your permission.
            </span>
            <button
              type="button"
              className="button"
              onClick={() => void allowCapture().then((allowed) => setCapture(!allowed))}
            >
              Allow screenshots
            </button>
          </p>
        ) : null}
        {notice ? (
          <p className="notice notice-warning" role="status">
            <TriangleAlert size={14} />
            <span>{notice.text}</span>
            {notice.action ? (
              <button type="button" className="button" onClick={notice.action.run}>
                {notice.action.label}
              </button>
            ) : null}
          </p>
        ) : null}
        <div className="composer">
          <Composer
            ref={composer}
            above={
              <MessageQueue
                messages={queued}
                session={session}
                onChanged={() => setReloads((n) => n + 1)}
                onError={(e, failed) => {
                  if (!onLost(e)) setError(failed);
                }}
              />
            }
            placeholder="Message the agent"
            picks={batch}
            shift={shift}
            onRemovePick={(number) => void batchStore.remove(number)}
            recordings={drafts}
            onRemoveRecording={(id) => void dropDrafts([id])}
            onChange={setText}
            onSubmit={send}
            canSend={(!!text.trim() || !!batch.length || !!drafts.length) && !sending}
            onNotice={setNotice}
          />
        </div>
      </div>
    </SentPillContext.Provider>
  );
}

/** A message the person sent, without the files sent with it, such as the
 *  screenshot sent with picks, and what became of it. */
function SentMessage({ message }: { message: SessionMessage }) {
  const said = withoutAttachments(message.text).trim();
  return (
    <div className="entry entry-message" data-testid="sent-message">
      <div className="entry-person">{said ? <Clamped text={said} pills /> : null}</div>
      <span className="entry-meta">{messageState(message)}</span>
    </div>
  );
}

/** A status the agent reported: a step, the start of a stage, its end, or
 *  a note in Markdown. */
function Status({ status }: { status: SessionStatus }) {
  return (
    <div className={`entry entry-status is-${status.kind}`}>
      {status.kind === "done" || status.kind === "start" ? (
        <span className="muted">{status.kind === "done" ? "Done: " : "Started: "}</span>
      ) : null}
      {status.kind === "note" ? <Clamped text={status.text} markdown /> : status.text}
    </div>
  );
}

function Reply({ text }: { text: string }) {
  return (
    <div className="entry entry-agent">
      <Clamped text={text} markdown />
    </div>
  );
}

/** One entry of the thread. What the side panel has no room for, such as
 *  comments on work items and the sessions an agent started, is left out:
 *  the app shows it. */
function ThreadEntry({ entry, canAnswer, onAnswered }: { entry: Entry; canAnswer: boolean; onAnswered: () => void }) {
  switch (entry.kind) {
    case "turn": {
      if (entry.part === "end") return entry.turn.reply ? <Reply text={entry.turn.reply} /> : null;
      const said = withoutAttachments(entry.turn.prompt ?? "").trim();
      if (!said) return null;
      return (
        <div className="entry entry-person">
          <Clamped text={said} pills />
        </div>
      );
    }
    case "turnReply": {
      const reply = entry.turn.replies?.[entry.reply];
      return reply ? <Reply text={reply.text} /> : null;
    }
    case "turnQueued": {
      const queued = entry.turn.queued?.[entry.queued];
      const said = withoutAttachments(queued?.text ?? "").trim();
      if (!said) return null;
      return (
        <div className="entry entry-message" data-testid="queued-message">
          <div className="entry-person">
            <Clamped text={said} pills />
          </div>
          {queued?.taken_at ? null : <span className="entry-meta">Queued in the terminal</span>}
        </div>
      );
    }
    case "statuses":
      return (
        <>
          {entry.statuses.map((status) => (
            <Status key={status.id} status={status} />
          ))}
        </>
      );
    case "started":
    case "finished":
    case "note":
      return <Status status={entry.status} />;
    case "message":
      return <SentMessage message={entry.message} />;
    case "item": {
      const review = entry.review;
      const waiting = review.status === "pending";
      if (waiting && canAnswer && review.kind === "question")
        return <QuestionCard review={review} onAnswered={onAnswered} />;
      return (
        <div className={`entry entry-review ${waiting ? "is-waiting" : ""}`}>
          <span>
            {review.kind === "question" ? "Question" : "Review"}: {review.title}
          </span>
          {waiting ? (
            <AppLink className="button button-quiet" href={`pinrail://reviews/${review.id}`}>
              <ExternalLink size={13} />
              Open in Pinrail
            </AppLink>
          ) : (
            <span className="entry-meta muted">{review.status}</span>
          )}
        </div>
      );
    }
    default:
      return null;
  }
}

/** Long text cut to a few lines, with Show more. An agent's text is
 *  Markdown, and the person's shows its picks as pills that open them. */
function Clamped({ text, markdown = false, pills = false }: { text: string; markdown?: boolean; pills?: boolean }) {
  const [open, setOpen] = useState(false);
  const prefixes = useSyncExternalStore(onItemPrefixes, itemPrefixesVersion);
  const html = useMemo(() => (markdown ? renderAs("note", text, prefixes) : null), [markdown, text, prefixes]);
  const long = text.length > 480 || text.split("\n").length > 8;
  const folded = long && !open;
  return (
    <>
      {html !== null ? (
        // the renderer keeps no raw HTML, and only safe links
        <div
          className={`markdown ${folded ? "is-folded" : ""}`}
          onClick={(event) => followMarkdownLink(event.target as HTMLElement, event)}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      ) : (
        <div className={folded ? "clamped" : undefined}>
          {pills ? <PickText text={text} renderPick={(pick, key) => <SentPill key={key} pick={pick} />} /> : text}
        </div>
      )}
      {long ? (
        <button type="button" className="show-more" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Show more"}
        </button>
      ) : null}
    </>
  );
}
