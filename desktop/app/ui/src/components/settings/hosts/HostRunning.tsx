import { AgentIcon } from "@pinrail/agent-icons";
import { useState } from "react";
import { useNavigate } from "react-router";
import { runtime } from "../../../api/runtime";
import { age } from "../../../lib/format";
import { STATE_LABEL, type State } from "../../../lib/sidebarSessions";
import { sessionPath } from "../../../lib/url";
import { useNow } from "../../../lib/useNow";
import { runningName, runningState, type Running } from "../../../lib/useRunning";
import { baseName } from "../../NewSession";
import { SettingsGroup } from "../layout";
import { StopAllDialog } from "./StopAllDialog";

/** How many sessions show before Show more. */
const SHOWN = 5;

/** How long an agent has to exit after Stop before Force stop is offered. */
const FORCE_AFTER_MS = 10_000;

/** The order of the sessions: what needs the person first, idle ones last. */
const ORDER: State[] = ["needs_you", "finished", "working", "unknown", "idle", "stopped"];

/** The sessions that run on a host, for its page: those that need the
 *  person first, and past the first few, the others on request. Clicking
 *  one closes Settings and opens the session, and Stop ends its agent. */
export function HostRunning({
  name,
  running,
  stoppable,
  onStopped,
  onLeave,
}: {
  name: string;
  running: Running[];
  /** whether the host is connected, so that its agents can be stopped */
  stoppable: boolean;
  /** reads the sessions again */
  onStopped: () => Promise<void>;
  onLeave: () => void;
}) {
  const navigate = useNavigate();
  // when Stop was pressed for each run that has not ended yet
  const [stopping, setStopping] = useState<ReadonlyMap<string, number>>(new Map());
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const now = useNow(1_000);
  const stop = async (ids: string[], force = false) => {
    setProblem(null);
    const at = Date.now();
    setStopping((current) => new Map([...current, ...ids.map((id) => [id, at] as const)]));
    const results = await Promise.allSettled(ids.map((id) => runtime.stop(id, force)));
    const failed = ids.filter((_, i) => results[i].status === "rejected");
    if (failed.length) {
      const { reason } = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      setProblem(reason instanceof Error ? reason.message : String(reason));
      // Stop can be pressed again
      setStopping((current) => new Map([...current].filter(([id]) => !failed.includes(id))));
    }
    await onStopped();
  };
  const [all, setAll] = useState(false);
  // the newest first within a state, as they come
  const sorted = [...running].sort((a, b) => ORDER.indexOf(runningState(a)) - ORDER.indexOf(runningState(b)));
  // a button for one more session would take the place of its row
  const long = sorted.length > SHOWN + 1;
  const shown = long && !all ? sorted.slice(0, SHOWN) : sorted;
  return (
    <SettingsGroup
      caption="Running now"
      action={
        stoppable && running.length > 1 ? (
          <button type="button" className="chrome-button settings-caption-action" onClick={() => setAsking(true)}>
            Stop all…
          </button>
        ) : null
      }
    >
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {running.length === 0 ? (
        <p className="host-page-empty">Nothing is running on {name}.</p>
      ) : (
        <ul className="host-page-list" aria-label={`Running on ${name}`}>
          {shown.map((r) => {
            const state = runningState(r);
            const since = stopping.get(r.run.id);
            const late = since !== undefined && now - since >= FORCE_AFTER_MS;
            return (
              <li key={r.run.id} className="host-run-row">
                <button
                  type="button"
                  className="host-page-item host-run"
                  // a session appears once its agent has reported it
                  disabled={!r.session}
                  onClick={() => {
                    if (!r.session) return;
                    onLeave();
                    void navigate(sessionPath(r.session));
                  }}
                >
                  <AgentIcon requestedBy={r.run.agent} size={18} />
                  <span className="host-agent-text">
                    <span className="host-agent-name truncate">{runningName(r)}</span>
                    <span className="host-agent-note truncate">
                      {late
                        ? `Has not exited ${FORCE_AFTER_MS / 1000} seconds after Stop`
                        : `${baseName(r.run.folder)}, for ${age(r.run.started_at)}`}
                    </span>
                  </span>
                  <span className={`host-run-state is-${state}`}>{STATE_LABEL[state]}</span>
                </button>
                {stoppable ? (
                  <button
                    type="button"
                    className={`chrome-button ${late ? "button-danger" : ""}`}
                    aria-label={`${late ? "Force stop" : "Stop"} ${runningName(r)}`}
                    disabled={since !== undefined && !late}
                    onClick={() => void stop([r.run.id], late)}
                  >
                    {late ? "Force stop" : since !== undefined ? "Stopping…" : "Stop"}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {long ? (
        <button type="button" className="host-link host-run-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${sorted.length - SHOWN} more`}
        </button>
      ) : null}
      {asking ? (
        <StopAllDialog
          name={name}
          running={sorted}
          onStop={() => {
            setAsking(false);
            void stop(sorted.map((r) => r.run.id));
          }}
          onClose={() => setAsking(false)}
        />
      ) : null}
    </SettingsGroup>
  );
}
