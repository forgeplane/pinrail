import { useRef } from "react";
import type { Shell } from "../../api/runtime";
import { shellFolder, shellProgram } from "../../lib/shells";
import { Dialog } from "../Dialog";

/** Asks before it closes a terminal in which a program runs. */
export function CloseTerminalDialog({
  shell,
  onClose,
  onConfirm,
}: {
  shell: Shell;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog labelledBy="close-terminal-title" className="discard-dialog" initialFocus={confirm} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="close-terminal-title">Close this terminal?</h2>
      </div>
      <p className="dim close-terminal-what">
        <code>{shellProgram(shell)}</code> is running in {shellFolder(shell)}. Closing the terminal stops it.
      </p>
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button ref={confirm} type="button" className="chrome-button button-danger" onClick={onConfirm}>
          Close terminal
        </button>
      </div>
    </Dialog>
  );
}
