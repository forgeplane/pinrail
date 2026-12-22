import { AgentIcon } from "@pinrail/agent-icons";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { age } from "../../../lib/format";
import { STATE_LABEL, type State } from "../../../lib/sidebarSessions";
import { sessionPath } from "../../../lib/url";
import { runningName, runningState, type Running } from "../../../lib/useRunning";
import { baseName } from "../../NewSession";
import { SettingsGroup } from "../layout";

/** How many sessions show before Show more. */
const SHOWN = 5;

/** The order of the sessions: what needs the person first, idle ones last. */
const ORDER: State[] = ["needs_you", "finished", "working", "unknown", "idle", "stopped"];

/** The sessions that run on a host, for its page: those that need the
 *  person first, and past the first few, the others on request. Clicking
 *  one closes Settings and opens the session. */
export function HostRunning({ name, running, onLeave }: { name: string; running: Running[]; onLeave: () => void }) {
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  // the newest first within a state, as they come
  const sorted = [...running].sort((a, b) => ORDER.indexOf(runningState(a)) - ORDER.indexOf(runningState(b)));
  // a button for one more session would take the place of its row
  const long = sorted.length > SHOWN + 1;
  const shown = long && !all ? sorted.slice(0, SHOWN) : sorted;
  return (
    <SettingsGroup caption="Running now">
      {running.length === 0 ? (
        <p className="host-page-empty">Nothing is running on {name}.</p>
      ) : (
        <ul className="host-page-list" aria-label={`Running on ${name}`}>
          {shown.map((r) => {
            const state = runningState(r);
            return (
              <li key={r.run.id}>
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
                      {baseName(r.run.folder)}, for {age(r.run.started_at)}
                    </span>
                  </span>
                  <span className={`host-run-state is-${state}`}>{STATE_LABEL[state]}</span>
                  <ChevronRight size={15} aria-hidden />
                </button>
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
    </SettingsGroup>
  );
}
