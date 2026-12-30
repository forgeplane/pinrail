// The sessions a list shows, kept current by live notices: a presence
// applies to its session's row from the notice, and anything else that can
// change the list reads it again, once for all the notices that come while
// a read runs.

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { Notice, Presence, Session } from "../api/types";
import { useNotice } from "../state/live";
import { useWorkspace } from "../state/workspace";
import { reuse } from "./reuse";
import { useLatest } from "./useLatest";

/** What can change a list of sessions: a run started from Pinrail adds
 *  its session before the agent reports, a status may change a session's
 *  stage or mark it done, the person may rename it, archiving one moves it
 *  in or out, and deleting one takes it out. Its repository may get another name. */
const CHANGES = new Set([
  "run_started",
  "session_status",
  "session_presence",
  "session_seen",
  "session_archived",
  "session_unarchived",
  "session_pinned",
  "session_unpinned",
  "session_renamed",
  "session_moved",
  "session_deleted",
  "repository_deleted",
  "projects_changed",
]);

const keyOf = (s: { agent: string; id: string }) => `${s.agent}/${s.id}`;

/** The sessions with `notice`'s presence on the session it names, or null
 *  when the notice carries none or names a session not in the list. */
export function withPresence(sessions: Session[], notice: Notice): Session[] | null {
  if (notice.kind !== "session_presence" && notice.kind !== "session_seen") return null;
  const about = notice.session as { agent: string; id: string; presence?: Presence } | undefined;
  const presence = about?.presence;
  if (!about || !presence) return null;
  const key = keyOf(about);
  const at = sessions.findIndex((s) => keyOf(s) === key);
  if (at < 0) return null;
  const next = [...sessions];
  next[at] = { ...sessions[at], presence, attention: presence.attention };
  return next;
}

/** Whether the notice is about one of the sessions. */
const listed = (sessions: Session[] | null, notice: Notice) => {
  const about = notice.session as { agent: string; id: string } | undefined;
  return !!about && !!sessions?.some((s) => keyOf(s) === keyOf(about));
};

/** The first `limit` sessions, with the archived ones when asked, read
 *  again on `reload` and on the notices that can change them. `onRead` is
 *  called with each list read, and how many sessions match in all. `parent`, as `agent/id`, keeps the sessions
 *  that session started, at any depth: such a list is read again only for a notice about
 *  one of them or for a new run. */
export function useSessionList(
  limit: number,
  archived: boolean,
  reload: unknown,
  onRead?: (sessions: Session[], total: number) => void,
  parent?: string,
): Session[] | null {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  // the list as last set, for a notice that comes before it is drawn
  const latest = useRef(sessions);
  const onReadRef = useLatest(onRead);
  // one read at a time: notices that come while one runs read the list
  // once more after it
  const reading = useRef<{ running: boolean; again: boolean }>({ running: false, again: false });
  // the selected workspace's sessions; those a session started are its own
  const scoped = useWorkspace().scope.workspace;
  const workspace = parent ? undefined : scoped;
  const params = useLatest({ limit, archived, parent, workspace });
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  const read = useCallback(async () => {
    const state = reading.current;
    if (state.running) {
      state.again = true;
      return;
    }
    state.running = true;
    try {
      do {
        state.again = false;
        const { limit, archived, parent, workspace } = params.current;
        try {
          const d = await api.sessions({
            limit: String(limit),
            include_archived: archived ? "true" : undefined,
            parent,
            nested: parent ? "true" : undefined,
            workspace,
          });
          if (!open.current) return;
          // sessions that did not change stay the same objects, whose rows
          // are not drawn again
          const next = latest.current ? reuse(latest.current, d.sessions, keyOf) : d.sessions;
          latest.current = next;
          setSessions(next);
          onReadRef.current?.(d.sessions, d.total);
        } catch {
          // the next notice or reload reads it again
        }
      } while (state.again && open.current);
    } finally {
      state.running = false;
    }
  }, [onReadRef, params]);

  useEffect(() => {
    read();
  }, [read, limit, archived, reload, parent, workspace]);

  useNotice((notice) => {
    if (!CHANGES.has(notice.kind)) return;
    if (parent && notice.kind !== "run_started" && !listed(latest.current, notice)) return;
    // a presence shows on its row at once; a read that runs meanwhile may
    // have read the list before it, so the list is read again after it
    const next = latest.current && withPresence(latest.current, notice);
    if (next) {
      latest.current = next;
      setSessions(next);
    }
    if (!next || reading.current.running) read();
  });

  return sessions;
}
