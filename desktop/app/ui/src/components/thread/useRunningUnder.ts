// The running sessions under a session, kept current by live notices: those
// its agent started, those they started, and so on.

import { useEffect, useState } from "react";
import { api } from "../../api/client";
import type { NamedSession } from "../../api/types";
import { useNotice } from "../../state/live";

/** What can change which sessions run under it, or what they are called. */
const CHANGES = new Set(["run_started", "run_bound", "run_ended", "session_renamed"]);
const NONE: NamedSession[] = [];

export function useRunningUnder({ agent, id }: { agent: string; id: string }): NamedSession[] {
  // what was read, for the session it was read for
  const [read, setRead] = useState<{
    key: string;
    sessions: NamedSession[];
  } | null>(null);
  const [changed, setChanged] = useState(0);
  const key = `${agent}/${id}`;
  useEffect(() => {
    let current = true;
    api
      .runningUnder(agent, id)
      .then((sessions) => current && setRead({ key: `${agent}/${id}`, sessions }))
      // the next notice reads it again
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agent, id, changed]);
  useNotice((notice) => {
    if (CHANGES.has(notice.kind)) setChanged((n) => n + 1);
  });
  return read && read.key === key ? read.sessions : NONE;
}

/** What a session is called among others: its handle, or else its name. */
export const calledBy = (session: NamedSession) => session.handle ?? session.name ?? session.id;
