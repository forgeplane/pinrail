// A session in the side panel: its name and state, its thread, and the
// field to message its agent. A question or review waiting on the person
// opens in the app.

import { api, errorMessage, runtime, type Session } from "@pinrail/client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SessionRef } from "../shared/originMemory";
import { messageState, sessionName, thread, type Entry } from "./model";
import { AddItem } from "./AddItem";
import { batchStore, useBatch } from "./batch";
import { SessionTerminal, useLiveRun } from "./SessionTerminal";
import { allowCapture, sendWithPicks } from "./sendPicks";
import { QuestionCard } from "./QuestionCard";
import { SentPicks } from "./SentPicks";
import { ShareTab } from "./ShareTab";

type Detail = Awaited<ReturnType<typeof api.session>>;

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
  onBack,
  onLost,
}: {
  session: SessionRef;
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
  const [sending, setSending] = useState(false);
  const batch = useBatch();
  /** the last picks went without a screenshot, for want of the permission */
  const [capture, setCapture] = useState(false);
  /** goes up with each batch sent, which loads the sent picks again */
  const [sentBatches, setSentBatches] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const run = useLiveRun(session, changes);
  const terminal = canAttach ? (run?.terminal ?? null) : null;
  const [view, setView] = useState<"terminal" | "thread">(() =>
    new URLSearchParams(location.hash.slice(1)).get("view") === "thread" ? "thread" : "terminal",
  );
  const showing = terminal ? view : "thread";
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

  const entries = detail ? thread(detail).slice(-SHOWN) : [];
  useEffect(() => {
    // a block, since newer browsers answer scrollIntoView with a promise,
    // which React would take for the effect's cleanup
    void end.current?.scrollIntoView({ block: "end" });
  }, [entries.length]);

  const send = () => {
    const message = text.trim();
    if ((!message && !batch.length) || sending) return;
    setSending(true);
    const sending_ = batch.length
      ? sendWithPicks(session, message, batch).then(({ message, shot }) => {
          void batchStore.clear();
          setCapture(shot === "needs-permission");
          setSentBatches((n) => n + 1);
          return message;
        })
      : api.sendMessage(session.agent, session.id, message, crypto.randomUUID());
    sending_.then(
      (sent) => {
        setSending(false);
        setText("");
        setDetail((d) => (d ? { ...d, messages: [...d.messages, sent] } : d));
      },
      (e: unknown) => {
        setSending(false);
        if (!onLost(e)) setError(errorMessage(e, "The message could not be sent."));
      },
    );
  };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  };

  const shown = detail?.session ?? summary;
  return (
    <div className="session-view">
      <div className="session-head">
        <button type="button" className="button button-quiet" onClick={onBack} aria-label="All sessions">
          ←
        </button>
        <div className="session-text">
          <h2 className="session-name">{shown ? sessionName(shown) : "Session"}</h2>
          <span className="session-line muted">{shown?.status?.text ?? shown?.title ?? ""}</span>
        </div>
        <div className="session-actions">
          {resumable ? (
            <button
              type="button"
              className="button"
              disabled={acting}
              onClick={() =>
                act(
                  () => runtime.resume(session, { ...size, local_id: crypto.randomUUID() }),
                  "The agent could not be resumed.",
                )
              }
            >
              Resume
            </button>
          ) : null}
          {canRun && run ? (
            <button
              type="button"
              className="button button-quiet"
              disabled={acting}
              onClick={() => act(() => runtime.stop(run.id), "The agent could not be stopped.")}
            >
              Stop
            </button>
          ) : null}
          {canAddItems && shown_?.repo ? (
            <button type="button" className="button button-quiet" onClick={() => setAdding(true)}>
              Add work item
            </button>
          ) : null}
        </div>
        {terminal ? (
          <div className="session-tools">
            <div className="switch" role="tablist" aria-label="View">
              {(["terminal", "thread"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={showing === v}
                  className={showing === v ? "is-on" : ""}
                  onClick={() => setView(v)}
                >
                  {v === "terminal" ? "Terminal" : "Thread"}
                </button>
              ))}
            </div>
            {inTab ? null : (
              <button
                type="button"
                className="button button-quiet"
                title="Open in a tab, at a tab's width"
                onClick={() =>
                  void chrome.tabs.create({
                    url: chrome.runtime.getURL(`panel.html#session=${session.agent}/${session.id}&view=${showing}`),
                  })
                }
              >
                Open in tab
              </button>
            )}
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
          Added {added}.
        </p>
      ) : null}
      <ShareTab session={session} name={shown ? sessionName(shown) : "this session"} />
      {terminal && showing === "terminal" ? <SessionTerminal terminal={terminal} /> : null}
      <div className="thread" aria-label="Thread" hidden={showing === "terminal"}>
        {detail === null && !error ? <p className="muted">Loading the thread…</p> : null}
        {detail && entries.length === 0 ? <p className="muted">Nothing in this session yet.</p> : null}
        {entries.map((entry, i) => (
          <ThreadEntry
            key={`${entry.kind}-${entry.at}-${i}`}
            entry={entry}
            canAnswer={canAnswer}
            onAnswered={() => setReloads((n) => n + 1)}
          />
        ))}
        <div ref={end} />
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <SentPicks session={session} changes={changes + sentBatches} />
      {capture ? (
        <p className="notice" role="status">
          The picks went without a screenshot: Chrome lets Pinrail capture a tab only with your permission.{" "}
          <button
            type="button"
            className="button"
            onClick={() => void allowCapture().then((allowed) => setCapture(!allowed))}
          >
            Allow screenshots
          </button>
        </p>
      ) : null}
      <div className="composer">
        <textarea
          aria-label="Message to the agent"
          placeholder={batch.length ? "Message the agent about the picks" : "Message the agent"}
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={keys}
        />
        <button
          type="button"
          className="button button-primary"
          disabled={(!text.trim() && !batch.length) || sending}
          onClick={send}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function ThreadEntry({ entry, canAnswer, onAnswered }: { entry: Entry; canAnswer: boolean; onAnswered: () => void }) {
  switch (entry.kind) {
    case "prompt":
      return <div className="entry entry-person">{entry.text}</div>;
    case "reply":
      return <div className="entry entry-agent">{entry.text}</div>;
    case "status":
      return (
        <div className={`entry entry-status is-${entry.status.kind}`}>
          {entry.status.kind === "done" || entry.status.kind === "start" ? (
            <span className="muted">{entry.status.kind === "done" ? "Done: " : "Started: "}</span>
          ) : null}
          {entry.status.text}
        </div>
      );
    case "message":
      return (
        <div className="entry entry-person" data-testid="sent-message">
          {entry.message.text}
          <span className="entry-meta muted">{messageState(entry.message)}</span>
        </div>
      );
    case "review": {
      const waiting = entry.review.status === "pending";
      if (waiting && canAnswer && entry.review.kind === "question")
        return <QuestionCard review={entry.review} onAnswered={onAnswered} />;
      return (
        <div className={`entry entry-review ${waiting ? "is-waiting" : ""}`}>
          <span>
            {entry.review.kind === "question" ? "Question" : "Review"}: {entry.review.title}
          </span>
          {waiting ? (
            <a className="button" href={`pinrail://reviews/${entry.review.id}`}>
              Open in Pinrail
            </a>
          ) : (
            <span className="entry-meta muted">{entry.review.status}</span>
          )}
        </div>
      );
    }
  }
}
