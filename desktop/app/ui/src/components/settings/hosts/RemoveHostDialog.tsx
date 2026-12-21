import { useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { ServerCommand } from "./ServerCommand";

export function RemoveHostDialog({
  host,
  onRemoved,
  onClose,
}: {
  host: Host;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the command that unpairs this computer there, when the server could not be told
  const [unpair, setUnpair] = useState<string | null>(null);

  const remove = async () => {
    try {
      const removed = await runtime.removeHost(host.id);
      if (removed?.unpair_command) setUnpair(removed.unpair_command);
      else onRemoved();
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  if (unpair) {
    return (
      <Dialog labelledBy="remove-host-title" className="host-dialog" onClose={onRemoved}>
        <div className="dialog-head">
          <h2 id="remove-host-title">{host.name} is removed</h2>
        </div>
        <p className="dim">
          Pinrail could not reach {host.name}, so it still lists this computer as a paired device. Run this on{" "}
          {host.name} to remove it:
          <ServerCommand command={unpair} />
        </p>
        <div className="dialog-actions">
          <button type="button" className="chrome-button button-primary" onClick={onRemoved}>
            Done
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog labelledBy="remove-host-title" className="host-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="remove-host-title">Remove {host.name}?</h2>
      </div>
      <p className="dim">
        Pinrail forgets this host. Sessions that ran on it stay in Pinrail, and you can add the host again later.
        {host.link.probe?.host_version ? (
          <>
            {" "}
            Pinrail stays installed on the server. To delete it there too, choose <b>Uninstall Pinrail</b> in the
            server's menu first.
          </>
        ) : null}
      </p>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" onClick={() => void remove()}>
          Remove
        </button>
      </div>
    </Dialog>
  );
}
