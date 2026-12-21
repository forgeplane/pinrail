import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostDevice } from "../../../api/runtime";
import { stamp } from "../../../lib/format";
import { Dialog } from "../../Dialog";
import { SettingsGroup } from "../layout";

/** The devices paired with a server, for its page, each with Unpair but
 *  this computer. Nothing shows until the server lists them. */
export function HostDevices({ host, linked }: { host: Host; linked: boolean }) {
  const [devices, setDevices] = useState<HostDevice[]>([]);
  const [removing, setRemoving] = useState<HostDevice | null>(null);

  // read again once the server connects, which then lists its devices
  const read = useCallback(() => {
    runtime.hostDevices(host.id).then(setDevices, () => {});
  }, [host.id]);
  useEffect(read, [read, linked]);

  if (devices.length === 0) return null;
  return (
    <SettingsGroup caption="Paired devices">
      <ul className="host-page-list" aria-label={`Devices paired with ${host.name}`}>
        {devices.map((device) => (
          <li key={device.key} className="host-page-item">
            <div className="host-agent-text">
              <span className="host-agent-name">{device.name}</span>
              <span className="host-agent-note">
                {device.removing
                  ? `Unpaired once Pinrail connects to ${host.name}.`
                  : `${device.this ? "This computer. " : ""}Paired on ${stamp(device.paired_at)}.`}
              </span>
            </div>
            <span />
            <div className="host-row-actions">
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
            </div>
          </li>
        ))}
      </ul>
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
    </SettingsGroup>
  );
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
