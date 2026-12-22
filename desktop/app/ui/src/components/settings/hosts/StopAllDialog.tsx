import { AgentIcon } from "@pinrail/agent-icons";
import { useRef } from "react";
import { runningName, type Running } from "../../../lib/useRunning";
import { Dialog } from "../../Dialog";
import { baseName } from "../../NewSession";

/** How many of the sessions the confirmation names before "and N more". */
const NAMED = 6;

/** Asks before it stops every session on the host called `name`. */
export function StopAllDialog({
  name,
  running,
  onStop,
  onClose,
}: {
  name: string;
  running: Running[];
  onStop: () => void;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const n = running.length;
  return (
    <Dialog labelledBy="stop-all-title" className="discard-dialog quit-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="stop-all-title">{n === 1 ? `Stop 1 session on ${name}?` : `Stop all ${n} sessions on ${name}?`}</h2>
      </div>
      <p className="dim">
        Each agent exits, and an agent that is working on a turn ends it. You can resume a stopped session from its
        page.
      </p>
      <ul className="quit-dialog-agents" aria-label="Sessions to stop">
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
        <button type="button" className="chrome-button button-danger" onClick={onStop}>
          {n === 1 ? "Stop the session" : "Stop all sessions"}
        </button>
      </div>
    </Dialog>
  );
}
