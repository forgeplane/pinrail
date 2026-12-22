import { SquareTerminal } from "lucide-react";
import { useRef } from "react";
import type { Shell } from "../../../api/runtime";
import { shellFolder, shellLabel } from "../../../lib/shells";
import { Dialog } from "../../Dialog";

/** How many of the terminals the confirmation names before "and N more". */
const NAMED = 6;

/** Asks before it closes every terminal on the host called `name`. */
export function CloseAllDialog({
  name,
  shells,
  onConfirm,
  onClose,
}: {
  name: string;
  shells: Shell[];
  onConfirm: () => void;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const n = shells.length;
  return (
    <Dialog labelledBy="close-all-title" className="discard-dialog quit-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="close-all-title">
          {n === 1 ? `Close 1 terminal on ${name}?` : `Close all ${n} terminals on ${name}?`}
        </h2>
      </div>
      <p className="dim">Closing a terminal stops the programs that run in it. The agents keep running.</p>
      <ul className="quit-dialog-agents" aria-label="Terminals to close">
        {shells.slice(0, NAMED).map((shell) => (
          <li key={shell.terminal}>
            <SquareTerminal size={14} aria-hidden />
            <span className="truncate" title={shellLabel(shell)}>
              {shellLabel(shell)}
            </span>
            {shell.busy ? <span className="dim">{shellFolder(shell)}</span> : null}
          </li>
        ))}
        {n > NAMED ? <li className="dim">and {n - NAMED} more</li> : null}
      </ul>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" onClick={onConfirm}>
          {n === 1 ? "Close the terminal" : "Close all terminals"}
        </button>
      </div>
    </Dialog>
  );
}
