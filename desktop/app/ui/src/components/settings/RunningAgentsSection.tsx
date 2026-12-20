// Settings › Running agents: every agent that runs in the terminal host,
// with its session, and Open, Stop and Stop all.

import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AgentIcon, agentOf } from "@pinrail/agent-icons";
import { Server } from "lucide-react";
import { api } from "../../api/client";
import { runtime, type HostStatus, type Run } from "../../api/runtime";
import type { Session } from "../../api/types";
import { age, stamp } from "../../lib/format";
import { sessionLabel } from "../../lib/sessions";
import { STATE_LABEL, stateOf, type State } from "../../lib/sidebarSessions";
import { sessionPath } from "../../lib/url";
import { useNow } from "../../lib/useNow";
import { Dialog } from "../Dialog";
import { baseName } from "../NewSession";
import { SettingsGroup, SettingsRow } from "./layout";

/** How often the list is read again while the section is open. */
const REFRESH_MS = 3_000;
/** How long an agent has to exit after Stop before Force stop is offered. */
const FORCE_AFTER_MS = 10_000;

/** A running agent: its run, and its session once Pinrail knows it. */
type Running = { run: Run; session: Session | null };

const keyOf = (s: { agent: string; id: string }) => `${s.agent}/${s.id}`;
const nameOf = ({ run, session }: Running) =>
  session ? sessionLabel(session) : `${agentOf(run.agent)?.label ?? run.agent} session`;

/** The running agents, newest first, each with its session. */
async function readRunning(): Promise<Running[]> {
  const [{ runs }, { sessions }] = await Promise.all([
    runtime.runs({ state: "live" }),
    api.sessions({ running: "true", limit: "500" }),
  ]);
  const byKey = new Map(sessions.map((s) => [keyOf(s), s]));
  return runs.map((run) => ({ run, session: run.session ? (byKey.get(keyOf(run.session)) ?? null) : null }));
}

/** The running agents, read again every few seconds. */
function useRunning(open: boolean) {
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

export function RunningAgentsSection({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { running, error, reload } = useRunning(open);
  const [host, setHost] = useState<HostStatus | null>(null);
  const [asking, setAsking] = useState(false);
  // when Stop was pressed for each run that has not ended yet
  const [stopping, setStopping] = useState<Map<string, number>>(new Map());
  const [problem, setProblem] = useState<string | null>(null);
  // Force stop appears once an agent has had its time to exit
  const now = useNow(1_000);

  useEffect(() => {
    if (!open) return;
    runtime
      .host()
      .then(setHost)
      .catch(() => setHost(null));
  }, [open]);

  const stop = async (ids: string[], force = false) => {
    setProblem(null);
    const now = Date.now();
    setStopping((current) => new Map([...current, ...ids.map((id) => [id, now] as const)]));
    const results = await Promise.allSettled(ids.map((id) => runtime.stop(id, force)));
    const failed = results.find((r) => r.status === "rejected");
    if (failed) setProblem(String((failed as PromiseRejectedResult).reason?.message ?? failed));
    await reload();
  };

  const openSession = (session: Session) => {
    onClose();
    navigate(sessionPath(session));
  };

  const list = running ?? [];
  const n = list.length;
  const caption =
    n === 0
      ? "No agents run in the terminal host."
      : `${n === 1 ? "1 agent runs" : `${n} agents run`} in the terminal host. They keep running when Pinrail quits.`;

  return (
    <>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {running ? (
        <SettingsGroup
          caption={caption}
          action={
            n > 0 ? (
              <button type="button" className="chrome-button settings-caption-action" onClick={() => setAsking(true)}>
                Stop all…
              </button>
            ) : null
          }
        >
          {n === 0 ? (
            <div className="running-agents-empty">
              Agents you start from a session or with pinrail start appear here.
            </div>
          ) : (
            list.map((r) => {
              const since = stopping.get(r.run.id);
              const late = since !== undefined && now - since >= FORCE_AFTER_MS;
              const state: State = r.session ? stateOf(r.session) : "unknown";
              return (
                <SettingsRow
                  key={r.run.id}
                  label={nameOf(r)}
                  icon={
                    <span className={`agent-mark is-${state}`} role="img" aria-label={STATE_LABEL[state]}>
                      <AgentIcon requestedBy={r.run.agent} size={18} />
                    </span>
                  }
                  description={
                    <span data-testid="running-agent-detail">
                      {[STATE_LABEL[state], baseName(r.run.folder), `running for ${age(r.run.started_at)}`].join(" · ")}
                      {r.run.host !== "local" ? (
                        <>
                          {" · "}
                          <span
                            className="running-agent-host"
                            title={`Runs on the server ${r.run.host_name ?? r.run.host}`}
                          >
                            <Server size={11} aria-hidden />
                            {r.run.host_name ?? r.run.host}
                          </span>
                        </>
                      ) : null}
                      {late ? <> · It has not exited {FORCE_AFTER_MS / 1000} seconds after Stop.</> : null}
                    </span>
                  }
                >
                  <div className="running-agents-actions">
                    {r.session ? (
                      <button type="button" className="chrome-button" onClick={() => openSession(r.session!)}>
                        Open
                      </button>
                    ) : null}
                    {late ? (
                      <button
                        type="button"
                        className="chrome-button button-danger"
                        onClick={() => void stop([r.run.id], true)}
                      >
                        Force stop
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="chrome-button"
                        aria-label={`Stop ${nameOf(r)}`}
                        disabled={since !== undefined}
                        onClick={() => void stop([r.run.id])}
                      >
                        {since !== undefined ? "Stopping…" : "Stop"}
                      </button>
                    )}
                  </div>
                </SettingsRow>
              );
            })
          )}
        </SettingsGroup>
      ) : null}
      {host?.info ? (
        <SettingsGroup caption="The terminal host">
          <SettingsRow
            label={`Pinrail Host ${host.info.version}`}
            description={`Started ${stamp(host.info.started_at)} · ${host.info.terminals} ${host.info.terminals === 1 ? "terminal" : "terminals"}`}
          />
        </SettingsGroup>
      ) : null}
      {asking ? (
        <StopAllDialog
          running={list}
          onStop={async () => {
            setAsking(false);
            await stop(list.map((r) => r.run.id));
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </>
  );
}

/** How many of the agents the confirmation names before "and N more". */
const NAMED = 6;

function StopAllDialog({
  running,
  onStop,
  onClose,
}: {
  running: Running[];
  onStop: () => Promise<void>;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const n = running.length;
  return (
    <Dialog labelledBy="stop-all-title" className="discard-dialog quit-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="stop-all-title">{n === 1 ? "Stop 1 agent?" : `Stop all ${n} agents?`}</h2>
      </div>
      <p className="dim">
        Each agent exits, and an agent that is working on a turn ends it. You can resume a stopped session from its
        page.
      </p>
      <ul className="quit-dialog-agents" aria-label="Agents to stop">
        {running.slice(0, NAMED).map((r) => (
          <li key={r.run.id}>
            <AgentIcon requestedBy={r.run.agent} size={14} />
            <span className="truncate" title={nameOf(r)}>
              {nameOf(r)}
            </span>
            <span className="dim" title={r.run.folder}>
              {baseName(r.run.folder)}
            </span>
          </li>
        ))}
        {n > NAMED ? <li className="dim">and {n - NAMED} more</li> : null}
      </ul>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" onClick={() => void onStop()}>
          {n === 1 ? "Stop the agent" : "Stop all agents"}
        </button>
      </div>
    </Dialog>
  );
}
