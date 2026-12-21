import { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostDirect } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { typedNetwork, NETWORK_NAMES } from "./format";

/** The port a server's host listens on unless the person sets another. */
const DIRECT_PORT = 47620;

/** Turns the direct connection of a server on or off, on the address the
 *  person picks from those found on the server, or types. */
export function DirectConnectionDialog({ host, onClose }: { host: Host; onClose: () => void }) {
  const [found, setFound] = useState<HostDirect | null>(null);
  const [picked, setPicked] = useState<string>("");
  const [typed, setTyped] = useState("");
  const [port, setPort] = useState(String(DIRECT_PORT));
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runtime.hostDirect(host.id).then(
      (direct) => {
        setFound(direct);
        const current = direct.direct?.addresses[0];
        const listed = direct.addresses.some((a) => a.address === current);
        if (current && !listed) {
          setPicked("other");
          setTyped(current);
        } else {
          setPicked(current ?? direct.addresses.find((a) => a.network === "tailscale")?.address ?? "");
        }
        if (direct.direct) setPort(String(direct.direct.port));
      },
      (e: unknown) => setProblem(errorMessage(e)),
    );
  }, [host.id]);

  const address = picked === "other" ? typed.trim() : picked;
  const network =
    picked === "other" ? typedNetwork(typed.trim()) : found?.addresses.find((a) => a.address === picked)?.network;
  const run = async (change: () => Promise<HostDirect>) => {
    setBusy(true);
    try {
      await change();
      onClose();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };
  // the dialog shows the first address; the others stay as they are
  const others = (found?.direct?.addresses.slice(1) ?? []).filter((a) => a !== address);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const number = /^\d+$/.test(port.trim()) ? Number(port.trim()) : NaN;
    if (!(number >= 1024 && number <= 65535)) {
      setProblem("The port must be a number from 1024 to 65535.");
      return;
    }
    void run(() => runtime.setHostDirect(host.id, [address, ...others], number));
  };

  return (
    <Dialog labelledBy="direct-title" className="host-dialog" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="dialog-head">
          <h2 id="direct-title">Direct connection to {host.name}</h2>
        </div>
        {host.kind === "direct" ? (
          <p className="dim">
            Pinrail connects to {host.name} at the address you choose. Before {host.name} stops listening on its current
            address, Pinrail checks that this computer can reach it at the new one. The connection is encrypted, and
            only devices paired with the server are accepted.
          </p>
        ) : (
          <p className="dim">
            Pinrail connects to {host.name} at the address you choose, without SSH, and uses SSH when the address cannot
            be reached. The connection is encrypted, and only devices paired with the server are accepted.
          </p>
        )}
        {found ? (
          <div className="host-field">
            <span className="host-field-label" id="direct-address-label">
              Address
            </span>
            <div className="ssh-config-list" role="radiogroup" aria-labelledby="direct-address-label">
              {found.addresses.map((a) => (
                <label key={a.address} className={`ssh-config-host ${picked === a.address ? "is-selected" : ""}`}>
                  <input
                    type="radio"
                    name="direct-address"
                    checked={picked === a.address}
                    onChange={() => setPicked(a.address)}
                  />
                  <span className="ssh-config-text">
                    <span className="ssh-config-alias mono">{a.address}</span>
                    <span className="ssh-config-where">{NETWORK_NAMES[a.network]}</span>
                  </span>
                </label>
              ))}
              <label className={`ssh-config-host ${picked === "other" ? "is-selected" : ""}`}>
                <input
                  type="radio"
                  name="direct-address"
                  checked={picked === "other"}
                  onChange={() => setPicked("other")}
                />
                <span className="ssh-config-text">
                  <span className="ssh-config-alias">Another address</span>
                  <span className="ssh-config-where">Such as one on a VPN</span>
                </span>
              </label>
            </div>
          </div>
        ) : null}
        {picked === "other" ? (
          <label className="host-field">
            <span className="host-field-label">IP address</span>
            <input
              className="settings-input mono"
              placeholder="10.8.0.2"
              value={typed}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(e) => {
                setTyped(e.target.value);
                setProblem(null);
              }}
            />
          </label>
        ) : null}
        {found ? (
          <label className="host-field">
            <span className="host-field-label">Port</span>
            <input
              className="settings-input mono"
              inputMode="numeric"
              value={port}
              onChange={(e) => {
                setPort(e.target.value);
                setProblem(null);
              }}
            />
          </label>
        ) : null}
        {network === "other" ? (
          <p className="notice">
            This address may be reachable from the internet. Choose it only if a firewall limits who can reach the port.
          </p>
        ) : null}
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
        <div className="dialog-actions">
          {found?.direct && host.kind !== "direct" ? (
            <button
              type="button"
              className="chrome-button dialog-action-start"
              disabled={busy}
              onClick={() => void run(() => runtime.stopHostDirect(host.id))}
            >
              Turn off
            </button>
          ) : null}
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="chrome-button button-primary" disabled={!found || !address || busy}>
            {found?.direct ? "Save" : "Turn on"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
