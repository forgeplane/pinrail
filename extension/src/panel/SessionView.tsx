// A session in the side panel: its name and state, its thread, and the
// field to message its agent. A question or review waiting on the person
// opens in the app.

import { api, errorMessage, type Session } from "@pinrail/client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SessionRef } from "../shared/originMemory";
import { messageState, sessionName, thread, type Entry } from "./model";

type Detail = Awaited<ReturnType<typeof api.session>>;

/** How many entries of the thread the panel shows, the latest. */
const SHOWN = 60;

export function SessionView({
  session,
  summary,
  changes,
  onBack,
  onLost,
}: {
  session: SessionRef;
  summary: Session | undefined;
  /** goes up with each change the app announces, which loads the thread again */
  changes: number;
  onBack: () => void;
  onLost: (error: unknown) => boolean;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const end = useRef<HTMLDivElement>(null);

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
  }, [session.agent, session.id, changes, onLost]);

  const entries = detail ? thread(detail).slice(-SHOWN) : [];
  useEffect(() => {
    // a block, since newer browsers answer scrollIntoView with a promise,
    // which React would take for the effect's cleanup
    void end.current?.scrollIntoView({ block: "end" });
  }, [entries.length]);

  const send = () => {
    const message = text.trim();
    if (!message || sending) return;
    setSending(true);
    api.sendMessage(session.agent, session.id, message, crypto.randomUUID()).then(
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
      </div>
      <div className="thread" aria-label="Thread">
        {detail === null && !error ? <p className="muted">Loading the thread…</p> : null}
        {detail && entries.length === 0 ? <p className="muted">Nothing in this session yet.</p> : null}
        {entries.map((entry, i) => (
          <ThreadEntry key={`${entry.kind}-${entry.at}-${i}`} entry={entry} />
        ))}
        <div ref={end} />
      </div>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="composer">
        <textarea
          aria-label="Message to the agent"
          placeholder="Message the agent"
          rows={3}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={keys}
        />
        <button type="button" className="button button-primary" disabled={!text.trim() || sending} onClick={send}>
          Send
        </button>
      </div>
    </div>
  );
}

function ThreadEntry({ entry }: { entry: Entry }) {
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
