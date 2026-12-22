import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostDirect } from "../../../api/runtime";
import { typedNetwork, NETWORK_NAMES } from "./format";

/** The port a server's host listens on unless the person sets another. */
const DIRECT_PORT = 47620;

/** How a server is reached, on its page: over SSH, or directly at one of
 *  the addresses found on the server or one the person types. A change
 *  takes effect with Save. A server paired with a code has no SSH to fall
 *  back to, so it always has an address. */
export function HostRoute({ host, linked, onChanged }: { host: Host; linked: boolean; onChanged: () => void }) {
  const [found, setFound] = useState<HostDirect | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const [port, setPort] = useState(String(DIRECT_PORT));
  const [portOpen, setPortOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ssh = host.kind !== "direct";

  /** What is set now, as the choice and the typed address show it. */
  const saved = useCallback(
    (direct: HostDirect) => {
      const current = direct.direct?.addresses[0];
      const listed = direct.addresses.some((a) => a.address === current);
      return {
        picked: current
          ? listed
            ? current
            : "other"
          : ssh
            ? "ssh"
            : (direct.addresses.find((a) => a.network === "tailscale")?.address ?? ""),
        typed: current && !listed ? current : "",
        port: String(direct.direct?.port ?? DIRECT_PORT),
      };
    },
    [ssh],
  );
  const reset = useCallback(
    (direct: HostDirect) => {
      const now = saved(direct);
      setFound(direct);
      setPicked(now.picked);
      setTyped(now.typed);
      setPort(now.port);
      setPortOpen(now.port !== String(DIRECT_PORT));
      setProblem(null);
    },
    [saved],
  );

  useEffect(() => {
    if (!linked) return;
    runtime.hostDirect(host.id).then(reset, (e: unknown) => setProblem(errorMessage(e)));
  }, [host.id, linked, reset]);

  if (!linked || !found) {
    return (
      <div className="host-fact">
        <span className="host-fact-name">Route</span>
        <span className="host-fact-value">
          {linked ? "Over SSH" : "Not connected"}
          {problem ? <small className="host-agents-error">{problem}</small> : null}
        </span>
        <span />
      </div>
    );
  }

  const now = saved(found);
  const address = picked === "other" ? typed.trim() : picked;
  const network =
    picked === "other" ? typedNetwork(typed.trim()) : found.addresses.find((a) => a.address === picked)?.network;
  const changed = picked !== now.picked || (picked === "other" && typed.trim() !== now.typed) || port !== now.port;
  // a saved direct address that does not answer leaves the server on SSH
  const fallback =
    ssh && !changed && now.picked !== "ssh" && host.link.connection?.route === "ssh"
      ? (found.direct?.addresses[0] ?? null)
      : null;
  const fallbackNetwork = found.addresses.find((a) => a.address === fallback)?.network;
  // the page shows the first address; the others stay as they are
  const others = (found.direct?.addresses.slice(1) ?? []).filter((a) => a !== address);

  const save = async () => {
    const number = /^\d+$/.test(port.trim()) ? Number(port.trim()) : NaN;
    if (picked !== "ssh" && !(number >= 1024 && number <= 65535)) {
      setProblem("The port must be a number from 1024 to 65535.");
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      reset(
        picked === "ssh"
          ? await runtime.stopHostDirect(host.id)
          : await runtime.setHostDirect(host.id, [address, ...others], number),
      );
      onChanged();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const choice = (value: string, label: string, where?: string, mono = false) => (
    <label key={value} className={`ssh-config-host ${picked === value ? "is-selected" : ""}`}>
      <input
        type="radio"
        name={`route-${host.id}`}
        checked={picked === value}
        onChange={() => {
          setPicked(value);
          setProblem(null);
        }}
      />
      <span className="ssh-config-text">
        <span className={`ssh-config-alias ${mono ? "mono" : ""}`}>{label}</span>
        {where ? <span className="ssh-config-where">{where}</span> : null}
      </span>
    </label>
  );

  return (
    <div className="host-fact host-route">
      <span className="host-fact-name" id={`route-${host.id}`}>
        Route
      </span>
      <div className="host-fact-value">
        <div className="ssh-config-list" role="radiogroup" aria-labelledby={`route-${host.id}`}>
          {ssh ? choice("ssh", "Over SSH") : null}
          {found.addresses.map((a) => choice(a.address, a.address, `Directly, ${NETWORK_NAMES[a.network]}`, true))}
          {choice("other", "Another address", "Such as one on a VPN")}
        </div>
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
        {picked === "ssh" ? null : portOpen ? (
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
        ) : (
          <small>
            Port {port} ·{" "}
            <button type="button" className="host-more-button" onClick={() => setPortOpen(true)}>
              Change port
            </button>
          </small>
        )}
        {fallback ? (
          <p className="notice notice-warning">
            {fallback} does not answer, so Pinrail connects over SSH.
            {fallbackNetwork === "tailscale" ? " Check that Tailscale is running on this computer." : ""}
          </p>
        ) : null}
        {network === "other" ? (
          <p className="notice">
            This address may be reachable from the internet. Choose it only if a firewall limits who can reach the port.
          </p>
        ) : null}
        <small>
          {ssh
            ? "Pinrail uses SSH when the direct address does not answer. The connection is encrypted, and only paired devices are accepted."
            : `Before ${host.name} stops listening on its current address, Pinrail checks that this computer can reach it at the new one.`}
        </small>
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
        {changed ? (
          <div className="host-route-actions">
            <button
              type="button"
              className="chrome-button button-primary"
              disabled={busy || (picked !== "ssh" && !address)}
              onClick={() => void save()}
            >
              Save
            </button>
            <button type="button" className="chrome-button" disabled={busy} onClick={() => reset(found)}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
      <span />
    </div>
  );
}
