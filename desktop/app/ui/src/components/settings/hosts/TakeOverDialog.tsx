import { useRef } from "react";
import type { Host } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { holderLine, holderOf, hostInText } from "./format";

/** What becomes of the agents on a host that is taken over. */
function agentsLine(host: Host, agents: number | null | undefined): string {
  const name = hostInText(host);
  if (agents === 0) return `No agents run on ${name}.`;
  if (agents === 1) return `1 agent runs on ${name} and keeps running.`;
  return agents ? `${agents} agents run on ${name} and keep running.` : `The agents on ${name} keep running.`;
}

/** Asks before this computer takes a host from the one that uses it, and
 *  says what that interrupts. */
export function TakeOverDialog({
  host,
  onConfirm,
  onClose,
}: {
  host: Host;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  const holder = holderOf(host);
  const action = holder?.lost ? "Take back" : "Take over";
  return (
    <Dialog labelledBy="take-over-title" className="host-dialog" initialFocus={confirm} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="take-over-title">
          {action} {hostInText(host)}?
        </h2>
      </div>
      <p className="dim">
        {holderLine(host)} {holder?.by.name ?? "The other computer"} will be disconnected from it.{" "}
        {agentsLine(host, holder?.by.agents)}
      </p>
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button ref={confirm} type="button" className="chrome-button button-primary" onClick={onConfirm}>
          {action}
        </button>
      </div>
    </Dialog>
  );
}
