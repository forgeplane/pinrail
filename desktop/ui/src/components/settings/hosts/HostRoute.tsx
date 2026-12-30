import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostDirect } from "../../../api/runtime";
import { NETWORK_NAMES, typedNetwork } from "./format";
import { intoView } from "./intoView";

/** The port a server's host listens on unless the person sets another. */
const DIRECT_PORT = 47620;

/** How long a new route has to connect before its address is said not to
 *  answer. */
const SWITCH_MS = 15_000;

/** How a connected server is reached, as a row of its page. Change opens
 *  the choice under it: over SSH, or directly at one of the addresses found
 *  on the server or one the person types. It takes effect with Save. A
 *  server paired with a code has no SSH to fall back to, so it always has
 *  an address. */
export function HostRoute({ host, onChanged }: { host: Host; onChanged: () => void }) {
  const [found, setFound] = useState<HostDirect | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [typed, setTyped] = useState("");
  const [port, setPort] = useState(String(DIRECT_PORT));
  const [portOpen, setPortOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  // a direct address was just saved, and the link has not moved to it yet
  const [switching, setSwitching] = useState(false);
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
    runtime.hostDirect(host.id).then(reset, (e: unknown) => setProblem(errorMessage(e)));
  }, [host.id, reset]);
  const route = host.link.connection?.route;
  if (switching && route === "direct") setSwitching(false);
  useEffect(() => {
    if (!switching) return;
    const timer = setTimeout(() => setSwitching(false), SWITCH_MS);
    return () => clearTimeout(timer);
  }, [switching]);

  if (!found) {
    return (
      <div className="host-fact">
        <span className="host-fact-name">Route</span>
        <span className="host-fact-value">
          {route === "direct" || !ssh ? "Direct" : "SSH"}
          {problem ? <small className="host-agents-error">{problem}</small> : null}
        </span>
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
    ssh && now.picked !== "ssh" && route === "ssh" && !switching ? (found.direct?.addresses[0] ?? null) : null;
  const current = found.direct?.addresses[0];
  const currentNetwork = current
    ? (found.addresses.find((a) => a.address === current)?.network ?? typedNetwork(current))
    : undefined;
  const currentName = currentNetwork === "tailscale" ? "Tailscale" : current;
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
      setSwitching(picked !== "ssh" && route === "ssh");
      setOpen(false);
      onChanged();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const choice = (value: string, label: string, where?: string, note?: string) => (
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
        <span className="ssh-config-alias">{label}</span>
        {where ? <span className="ssh-config-where mono">{where}</span> : null}
      </span>
      {note ? <span className="host-route-note">{note}</span> : null}
    </label>
  );

  // a server that SSH reaches falls back to it
  const then = ssh ? ", then SSH" : "";
  return (
    <>
      <div className="host-fact">
        <span className="host-fact-name" id={`route-${host.id}`}>
          Route
        </span>
        <span className="host-fact-value">
          {open ? (
            "Choose how Pinrail connects"
          ) : !current ? (
            "SSH"
          ) : switching ? (
            `Switching to ${currentName}…`
          ) : fallback ? (
            <>
              SSH <span className="host-fact-warn">because {currentName} does not answer</span>
            </>
          ) : (
            <>
              {currentNetwork ? NETWORK_NAMES[currentNetwork] : "Direct"} <span className="mono dim">{current}</span>
            </>
          )}
        </span>
        {open ? null : (
          <button type="button" className="host-link" aria-label="Change the route" onClick={() => setOpen(true)}>
            Change
          </button>
        )}
      </div>
      {open ? (
        <div className="host-fact-panel host-route" ref={intoView}>
          <div className="host-route-choices" role="radiogroup" aria-labelledby={`route-${host.id}`}>
            {ssh ? choice("ssh", "SSH only") : null}
            {found.addresses.map((a) =>
              choice(
                a.address,
                `${NETWORK_NAMES[a.network]}${then}`,
                a.address,
                a.address === fallback ? "No answer now" : a.network === "other" ? "Needs a firewall" : undefined,
              ),
            )}
            {choice("other", "Another address", undefined, picked !== "other" ? "Such as one on a VPN" : undefined)}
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
          {picked !== "ssh" && portOpen ? (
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
          {fallback && !changed && currentNetwork === "tailscale" ? (
            <p className="host-route-hint">Check that Tailscale is running on this computer and on {host.name}.</p>
          ) : null}
          {network === "other" ? (
            <p className="host-route-hint">
              This address may be reachable from the internet. Choose it only if a firewall limits who can reach the
              port.
            </p>
          ) : null}
          {!ssh ? (
            <p className="host-route-hint">
              Before {host.name} stops listening on its current address, Pinrail checks that this computer can reach it
              at the new one.
            </p>
          ) : null}
          {problem ? <p className="notice notice-danger">{problem}</p> : null}
          <div className="host-route-actions">
            {picked !== "ssh" && !portOpen ? (
              <span>
                Port {port} ·{" "}
                <button type="button" className="host-link" aria-label="Change port" onClick={() => setPortOpen(true)}>
                  Change
                </button>
              </span>
            ) : (
              <span />
            )}
            <button
              type="button"
              className="chrome-button"
              disabled={busy}
              onClick={() => {
                reset(found);
                setOpen(false);
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="chrome-button button-primary"
              disabled={busy || !changed || (picked !== "ssh" && !address)}
              onClick={() => void save()}
            >
              Save
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
