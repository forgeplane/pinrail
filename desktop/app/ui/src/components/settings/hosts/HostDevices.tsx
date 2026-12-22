import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostDevice } from "../../../api/runtime";
import { stamp } from "../../../lib/format";
import { Dialog } from "../../Dialog";
import { SettingsGroup } from "../layout";
import { intoView } from "./intoView";

/** The devices paired with a server, as a row of its page. Manage lists
 *  them under it, each with Unpair but this computer. Nothing shows until
 *  the server lists them, or while it is not connected and no other device
 *  could be unpaired. */
export function HostDevices({ host, linked }: { host: Host; linked: boolean }) {
  const [devices, setDevices] = useState<HostDevice[]>([]);
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<HostDevice | null>(null);

  // read again once the server connects, which then lists its devices
  const read = useCallback(() => {
    runtime.hostDevices(host.id).then(setDevices, () => {});
  }, [host.id]);
  useEffect(read, [read, linked]);

  const others = devices.some((d) => !d.this);
  if (devices.length === 0 || (!linked && !others)) return null;
  const row = (
    <>
      <div className="host-fact">
        <span className="host-fact-name">Paired devices</span>
        <span className="host-fact-value truncate">
          {devices.map((d) => (d.this ? "This computer" : d.name)).join(", ")}
        </span>
        {others ? (
          <button
            type="button"
            className="host-link"
            aria-label={open ? "Close the paired devices" : "Manage the paired devices"}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {open ? "Close" : "Manage"}
          </button>
        ) : null}
      </div>
      {open && others ? (
        <ul ref={intoView} className="host-fact-panel" aria-label={`Devices paired with ${host.name}`}>
          {devices.map((device) => (
            <li key={device.key} className="host-device">
              <div className="host-agent-text">
                <span className="host-agent-name">{device.name}</span>
                <span className="host-agent-note">
                  {device.removing
                    ? `Unpaired once Pinrail connects to ${host.name}.`
                    : `${device.this ? "This computer. " : ""}Paired on ${stamp(device.paired_at)}.`}
                </span>
              </div>
              {device.this || device.removing ? null : (
                <button
                  type="button"
                  className="host-text-button"
                  aria-label={`Unpair ${device.name}`}
                  onClick={() => setRemoving(device)}
                >
                  Unpair
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {removing ? (
        <RemoveDeviceDialog
          host={host}
          device={removing}
          onRemoved={(left) => {
            setDevices(left);
            setRemoving(null);
          }}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </>
  );
  // the rows of the Connection section hold it while the server is connected
  return linked ? row : <SettingsGroup caption="Connection">{row}</SettingsGroup>;
}

function RemoveDeviceDialog({
  host,
  device,
  onRemoved,
  onClose,
}: {
  host: Host;
  device: HostDevice;
  onRemoved: (left: HostDevice[]) => void;
  onClose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const remove = async () => {
    try {
      onRemoved(await runtime.removeHostDevice(host.id, device.key));
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  return (
    <Dialog labelledBy="remove-device-title" className="host-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="remove-device-title">
          Unpair {device.name} from {host.name}?
        </h2>
      </div>
      <p className="dim">
        {device.name} can no longer connect directly to this server. If it has an SSH key for the server, it can still
        log in with SSH and pair again from there. To prevent that, remove its SSH key from the server too.
      </p>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" onClick={() => void remove()}>
          Unpair
        </button>
      </div>
    </Dialog>
  );
}
