// The paired side panel: the sessions grouped by the attention they ask,
// with filters, the tabs shared with each, and the session the person opens. The session last used beside the
// active tab's site opens by itself. Both follow the app's events.

import { age, api, sessionLabel, subscribe, waitingOn, type Session } from "@pinrail/client";
import { AgentIcon } from "@pinrail/agent-icons";
import { setItemPrefixes } from "@pinrail/markdown";
import {
  ChevronDown,
  ChevronRight,
  GitBranch,
  Globe,
  Info,
  MessagesSquare,
  Pin,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { activeOrigin, rememberSession, rememberedSession, type SessionRef } from "../shared/originMemory";
import { SHARES, sessionKey, sessionToFollow, type Shares } from "../shared/share";
import { useStored } from "../shared/stored";
import { useMinute } from "../shared/useMinute";
import { asks, groupSessions, needingYou, sessionTip, sessionWhere } from "./model";
import { NewSession } from "./NewSession";
import { SessionView } from "./SessionView";
import { useActiveTab } from "./useTab";

/** Which sessions the list shows: all, those of one group, or those with a shared tab. */
type Filter = "all" | "needs_you" | "working" | "finished" | "idle" | "shared";

const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "needs_you", label: "Needs you" },
  { key: "working", label: "Working" },
  { key: "finished", label: "Finished" },
  { key: "idle", label: "Idle" },
  { key: "shared", label: "Shared tabs" },
];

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
  /** the session the panel started last, whose terminal fits the panel */
  const [started, setStarted] = useState<SessionRef | null>(null);
  /** what the panel says of the session remembered for the site */
  const [remembered, setRemembered] = useState<string | null>(null);
  const [changes, setChanges] = useState(0);
  const origin = useRef<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [folded, setFolded] = useState<Set<string>>(() => new Set(["stopped"]));
  const shares = useStored<Shares>(SHARES);
  const sharesNow = useRef(shares);
  sharesNow.current = shares;
  const activeTab = useActiveTab()?.id ?? null;

  // going to a tab shared with other sessions opens the one it was shared with last
  useEffect(() => {
    if (activeTab === null) return;
    setOpen((was) => (was && sessionToFollow(sharesNow.current?.[activeTab], was)) || was);
  }, [activeTab]);
  const now = useMinute();
  /** the sites shared with each session, by `<agent>/<id>` */
  const sharedTabs = new Map<string, string[]>();
  for (const share of Object.values(shares ?? {})) {
    for (const session of share.sessions) {
      const key = sessionKey(session);
      sharedTabs.set(key, [...(sharedTabs.get(key) ?? []), share.origin.replace(/^https?:\/\//, "")]);
    }
  }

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

  const loadPrefixes = useCallback(
    () =>
      api
        .projects()
        .then((listing) => {
          const known = [...listing.projects.flatMap((p) => p.repos), ...listing.loose]
            .map((r) => r.prefix)
            .filter((p): p is string => !!p);
          knownPrefixes.current = new Set(known);
          setItemPrefixes(known, listing.old_prefixes);
        })
        .catch(() => {}),
    [],
  );
  const knownPrefixes = useRef(new Set<string>());

  useEffect(() => {
    void loadPrefixes();
  }, [loadPrefixes]);

  // the app's events: a change to sessions loads them again, at most every half second
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const close = subscribe({
      onNotice: (notice) => {
        if (
          notice.kind === "resync" ||
          notice.kind === "projects_changed" ||
          notice.kind === "repository_deleted" ||
          notice.kind === "prefix_changed"
        ) {
          void loadPrefixes();
        } else if (notice.subject?.kind === "item") {
          const prefix = notice.subject.key.replace(/-\d+$/, "");
          if (!knownPrefixes.current.has(prefix)) void loadPrefixes();
        }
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
  }, [load, loadPrefixes]);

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
        started={started?.agent === open.agent && started.id === open.id}
        onBack={() => {
          setOpen(null);
          setStarted(null);
        }}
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
        onStarted={(ref) => {
          setCreating(false);
          setStarted(ref);
          void load();
          choose({ ...ref } as Session);
        }}
      />
    );
  if (!sessions) return <p className="empty-state">Loading the sessions…</p>;
  const groups = groupSessions(sessions.filter((s) => !s.archived_at));
  const shown = groups
    .filter((g) => filter === "all" || filter === "shared" || g.key === filter || g.key === "pinned")
    .map((g) =>
      filter === "shared"
        ? { ...g, sessions: g.sessions.filter((s) => sharedTabs.has(`${s.agent}/${s.id}`)) }
        : // the Pinned group keeps the sessions the tab asks for
          g.key === "pinned" && filter !== "all"
          ? { ...g, sessions: g.sessions.filter((s) => asks(s, filter)) }
          : g,
    )
    .filter((g) => g.sessions.length > 0);
  return (
    <div className="sessions">
      <div className="sessions-head">
        <h2>Sessions</h2>
        {canRun ? (
          <button
            type="button"
            className="button button-primary sessions-new"
            title="Start an agent"
            onClick={() => setCreating(true)}
          >
            <Plus size={13} strokeWidth={2.5} aria-hidden />
            New session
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
      ) : (
        <div className="session-filters" role="group" aria-label="Show">
          {FILTERS.map(({ key, label }) => (
            <button
              key={key}
              type="button"
              className="session-filter"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {key === "shared" ? <Globe size={11} aria-hidden /> : null}
              {label}
            </button>
          ))}
        </div>
      )}
      {groups.length > 0 && shown.length === 0 ? (
        <p className="session-none muted">
          {filter === "shared" ? "No tab is shared with a session." : "No session is in this state."}
        </p>
      ) : null}
      {shown.map((group) => {
        const isFolded = folded.has(group.key);
        return (
          <section key={group.key} className={`session-group is-${group.key}`} aria-label={group.label}>
            <h2>
              <button
                type="button"
                aria-expanded={!isFolded}
                onClick={() => {
                  const next = new Set(folded);
                  if (isFolded) next.delete(group.key);
                  else next.add(group.key);
                  setFolded(next);
                }}
              >
                {isFolded ? <ChevronRight size={11} aria-hidden /> : <ChevronDown size={11} aria-hidden />}
                {group.label}
                <span className="session-count">{group.sessions.length}</span>
              </button>
            </h2>
            {isFolded ? null : (
              <ul>
                {group.sessions.map((session) => {
                  const where = sessionWhere(session);
                  const tabs = sharedTabs.get(`${session.agent}/${session.id}`) ?? [];
                  const waiting = waitingOn(session);
                  return (
                    <li key={`${session.agent}/${session.id}`}>
                      <button
                        type="button"
                        className={`session-row is-${session.attention ?? "unknown"}`}
                        title={sessionTip(session)}
                        onClick={() => choose(session)}
                      >
                        <span className={`session-mark is-${session.attention ?? "unknown"}`}>
                          <AgentIcon requestedBy={session.agent} size={16} />
                        </span>
                        <span className="session-text">
                          <span className="session-first">
                            <span className="session-name">{sessionLabel(session)}</span>
                            {group.key === "pinned" ? (
                              <span className="session-pin" role="img" aria-label="Pinned">
                                <Pin size={11} aria-hidden />
                              </span>
                            ) : null}
                            {waiting ? (
                              <span className="session-waiting" title={`${waiting} waiting for you`}>
                                {waiting}
                              </span>
                            ) : null}
                            <span className="session-age">{age(session.last_at, now)}</span>
                          </span>
                          <span className="session-second">
                            {where.place ? (
                              <span className="session-where">
                                <span className="session-folder">{where.place}</span>
                                {where.branch ? (
                                  <>
                                    <span className="session-sep" aria-hidden>
                                      ·
                                    </span>
                                    <GitBranch size={10} aria-hidden />
                                    <span className="session-branch">{where.branch}</span>
                                  </>
                                ) : null}
                              </span>
                            ) : null}
                            {tabs.length ? (
                              <span className="session-tabs" aria-label="Shared tabs">
                                {tabs.slice(0, 2).map((tab) => (
                                  <span key={tab} className="session-tab">
                                    <Globe size={10} aria-hidden />
                                    {tab}
                                  </span>
                                ))}
                                {tabs.length > 2 ? (
                                  <span className="session-tab is-more">+{tabs.length - 2}</span>
                                ) : null}
                              </span>
                            ) : null}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
