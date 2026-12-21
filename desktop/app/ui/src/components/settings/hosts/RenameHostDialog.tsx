import { useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { Dialog } from "../../Dialog";

export function RenameHostDialog({
  host,
  onRenamed,
  onClose,
}: {
  host: Host;
  onRenamed: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(host.name);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await runtime.renameHost(host.id, name);
      onRenamed();
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  return (
    <Dialog labelledBy="rename-host-title" className="host-dialog" initialFocus={input} onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="dialog-head">
          <h2 id="rename-host-title">Rename {host.name}</h2>
        </div>
        <label className="host-field">
          <span className="host-field-label">Name</span>
          <input
            ref={input}
            className="settings-input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setProblem(null);
            }}
          />
        </label>
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
        <div className="dialog-actions">
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="chrome-button button-primary" disabled={!name.trim()}>
            Rename
          </button>
        </div>
      </form>
    </Dialog>
  );
}
