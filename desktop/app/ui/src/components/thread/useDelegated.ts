// What a session's agent did with other sessions, kept current by live
// notices: the sessions it started and stopped, and the messages it sent.

import { useEffect, useMemo, useState } from "react";
import { runtime, type Delegated } from "../../api/runtime";
import type { Notice } from "../../api/types";
import { delegations, type Delegation } from "../../lib/sessions";
import { useNotice } from "../../state/live";

/** A run that starts, ends or moves may be one the session started, and a
 *  rename may rename one. */
const RUN_CHANGES = new Set(["run_started", "run_bound", "run_ended", "session_renamed"]);
/** A message's notices, which name the session that sent it. */
const MESSAGE_CHANGES = new Set(["session_message_sent", "session_message_deleted"]);

/** Whether the notice is about a message the session's agent sent. */
function sentBy(notice: Notice, named: { agent: string; id: string }): boolean {
  const about = notice.session as { message?: { from?: { agent: string; id: string } | null } } | undefined;
  const from = about?.message?.from;
  return !!from && from.agent === named.agent && from.id === named.id;
}

/** The lines of what the session's agent did with other sessions, read
 *  again on the notices that can change them. Nothing while `named` is
 *  null. */
export function useDelegated(named: { agent: string; id: string } | null): Delegation[] {
  // what was read, for the session it was read for
  const [read, setRead] = useState<{ key: string; delegated: Delegated } | null>(null);
  const [changed, setChanged] = useState(0);
  const agent = named?.agent;
  const id = named?.id;
  useEffect(() => {
    if (!agent || !id) return;
    let current = true;
    runtime
      .delegated(agent, id)
      .then((delegated) => current && setRead({ key: `${agent}/${id}`, delegated }))
      // the next notice reads it again
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [agent, id, changed]);
  useNotice((notice) => {
    if (!agent || !id) return;
    if (RUN_CHANGES.has(notice.kind) || (MESSAGE_CHANGES.has(notice.kind) && sentBy(notice, { agent, id })))
      setChanged((n) => n + 1);
  });
  const key = agent && id ? `${agent}/${id}` : null;
  return useMemo(() => (read && read.key === key ? delegations(read.delegated) : NONE), [read, key]);
}

const NONE: Delegation[] = [];
