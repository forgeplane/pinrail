// The paired side panel: the sessions grouped by the attention they ask,
// and the session the person opens. The session last used beside the
// active tab's site opens by itself. Both follow the app's events.

import { api, subscribe, type Session } from "@pinrail/client";
import { Info, MessagesSquare, Plus, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { activeOrigin, rememberSession, rememberedSession, type SessionRef } from "../shared/originMemory";
import { groupSessions, needingYou, sessionLine, sessionName } from "./model";
import { NewSession } from "./NewSession";
import { SessionView } from "./SessionView";

/** The session a tab of the panel was opened on, as `#session=<agent>/<id>`. */
function sessionInAddress(): SessionRef | null {
  const named = new URLSearchParams(location.hash.slice(1)).get("session");
  const [agent, id] = named?.split("/") ?? [];
  return agent && id ? { agent, id } : null;
}

export function Sessions({
  onLost,
  canAttach,
  canAnswer,
  canRun,
  canAddItems,
}: {
  onLost: (error: unknown) => boolean;
  canAttach: boolean;
  canAnswer: boolean;
  canRun: boolean;
  canAddItems: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<SessionRef | null>(sessionInAddress);
  /** what the panel says of the session remembered for the site */
  const [remembered, setRemembered] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const origin = useRef<string | null>(null);

  const load = useCallback(
    () =>
      api.sessions().then(
        ({ sessions }) => {
          setSessions(sessions);
          setError(null);
          void chrome.action.setBadgeText({ text: needingYou(sessions) ? String(needingYou(sessions)) : "" });
          return sessions;
        },
        (e: unknown) => {
          if (!onLost(e)) setError("The sessions could not be loaded.");
          return null;
        },
      ),
    [onLost],
  );

  // the session remembered for the active tab's site opens first
  useEffect(() => {
    void Promise.all([load(), activeOrigin()]).then(async ([list, site]) => {
      origin.current = site;
      if (!site || !list || sessionInAddress()) return;
      const ref = await rememberedSession(site);
      if (!ref) return;
      const session = list.find((s) => s.agent === ref.agent && s.id === ref.id);
      if (!session || session.archived_at) {
        setRemembered(`The session you used on ${new URL(site).host} has ended or was archived.`);
        return;
      }
      setOpen(ref);
    });
  }, [load]);

  // the app's events: a change to sessions loads them again, at most every half second
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = subscribe({
      onNotice: (notice) => {
        if (!notice.kind.startsWith("session") && !notice.kind.startsWith("run") && notice.review_id === null) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          void load();
          setChanges((n) => n + 1);
        }, 500);
      },
    });
    return () => {
      clearTimeout(timer);
      close();
    };
  }, [load]);

  const choose = (session: Session) => {
    const ref = { agent: session.agent, id: session.id };
    setOpen(ref);
    setRemembered(null);
    if (origin.current) void rememberSession(origin.current, ref);
  };

  if (open) {
    const session = sessions?.find((s) => s.agent === open.agent && s.id === open.id);
    return (
      <SessionView
        session={open}
        summary={session}
        changes={changes}
        canAttach={canAttach}
        canAnswer={canAnswer}
        canRun={canRun}
        canAddItems={canAddItems}
        onBack={() => setOpen(null)}
        onLost={onLost}
      />
    );
  }

  if (error)
    return (
      <p className="notice notice-danger" role="alert">
        <TriangleAlert size={14} />
        <span>{error}</span>
      </p>
    );
  if (creating)
    return (
      <NewSession
        onCancel={() => setCreating(false)}
        onStarted={(started) => {
          setCreating(false);
          void load();
          choose({ ...started } as Session);
        }}
      />
    );
  if (!sessions) return <p className="empty-state">Loading the sessions…</p>;
  const groups = groupSessions(sessions.filter((s) => !s.archived_at));
  return (
    <div className="sessions">
      <div className="sessions-head">
        <h2>Sessions</h2>
        {canRun ? (
          <button
            type="button"
            className="icon-button"
            aria-label="New session"
            title="Start an agent"
            onClick={() => setCreating(true)}
          >
            <Plus size={16} />
          </button>
        ) : null}
      </div>
      {remembered ? (
        <p className="notice">
          <Info size={14} />
          <span>{remembered}</span>
        </p>
      ) : null}
      {groups.length === 0 ? (
        <div className="empty-state">
          <MessagesSquare size={28} />
          <h2>No sessions yet</h2>
          <p>Sessions appear here when an agent reports to Pinrail.</p>
        </div>
      ) : null}
      {groups.map((group) => (
        <section key={group.key} className="session-group" aria-label={group.label}>
          <h2>{group.label}</h2>
          <ul>
            {group.sessions.map((session) => (
              <li key={`${session.agent}/${session.id}`}>
                <button type="button" className="session-row" onClick={() => choose(session)}>
                  <span className={`dot is-${session.attention ?? "unknown"}`} aria-hidden />
                  <span className="session-text">
                    <span className="session-name">{sessionName(session)}</span>
                    <span className="session-line muted">{sessionLine(session)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
