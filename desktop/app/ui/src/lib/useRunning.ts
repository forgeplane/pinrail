// The agents that run in the terminal hosts, each with its session, for
// Settings › Running agents and Settings › Hosts.

import { useCallback, useEffect, useState } from "react";
import { agentOf } from "@pinrail/agent-icons";
import { api } from "../api/client";
import { runtime, type Run } from "../api/runtime";
import type { Session } from "../api/types";
import { sessionLabel } from "./sessions";
import { stateOf, type State } from "./sidebarSessions";

/** How often the list is read again while it shows. */
const REFRESH_MS = 3_000;

/** A running agent: its run, and its session once Pinrail knows it. */
export type Running = { run: Run; session: Session | null };

const keyOf = (s: { agent: string; id: string }) => `${s.agent}/${s.id}`;
export const runningName = ({ run, session }: Running) =>
  session ? sessionLabel(session) : `${agentOf(run.agent)?.label ?? run.agent} session`;
export const runningState = ({ session }: Running): State => (session ? stateOf(session) : "unknown");

/** The running agents, newest first, each with its session. */
async function readRunning(): Promise<Running[]> {
  const [{ runs }, { sessions }] = await Promise.all([
    runtime.runs({ state: "live" }),
    api.sessions({ running: "true", limit: "500" }),
  ]);
  const byKey = new Map(sessions.map((s) => [keyOf(s), s]));
  return runs.map((run) => ({ run, session: run.session ? (byKey.get(keyOf(run.session)) ?? null) : null }));
}

/** The running agents while `open`, read again every few seconds. */
export function useRunning(open: boolean) {
  const [running, setRunning] = useState<Running[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(
    () =>
      readRunning().then(
        (list) => {
          setRunning(list);
          setError(null);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [],
  );
  useEffect(() => {
    if (!open) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, load]);
  return { running, error, reload: load };
}
