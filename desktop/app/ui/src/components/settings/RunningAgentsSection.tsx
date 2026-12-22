// Settings › Running agents: every agent that runs in the terminal host,
// with its session, and Open, Stop and Stop all.

import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { AgentIcon } from "@pinrail/agent-icons";
import { runtime, type HostStatus } from "../../api/runtime";
import type { Session } from "../../api/types";
import { age, stamp } from "../../lib/format";
import { STATE_LABEL } from "../../lib/sidebarSessions";
import { sessionPath } from "../../lib/url";
import { useNow } from "../../lib/useNow";
import { runningName, runningState, useRunning, type Running } from "../../lib/useRunning";
import { useHosts } from "../../lib/hosts";
import { Dialog } from "../Dialog";
import { HostIcon } from "../HostIcon";
import { baseName } from "../NewSession";
import { SettingsGroup, SettingsRow } from "./layout";

/** How long an agent has to exit after Stop before Force stop is offered. */
const FORCE_AFTER_MS = 10_000;

export function RunningAgentsSection({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { running, error, reload } = useRunning(open);
  const hosts = useHosts(open && !!running?.some((r) => r.run.host !== "local"));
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
              const state = runningState(r);
              return (
                <SettingsRow
                  key={r.run.id}
                  label={runningName(r)}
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
                            <HostIcon host={hosts?.get(r.run.host)} size={11} />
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
                        aria-label={`Stop ${runningName(r)}`}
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
            <span className="truncate" title={runningName(r)}>
              {runningName(r)}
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
