// Settings › Hosts: this computer and the servers the person added, with
// Add a host, Rename and Remove.

import { Laptop, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../api/client";
import { runtime, type Host, type SshConfigHost } from "../../api/runtime";
import { Dialog } from "../Dialog";
import { SettingsGroup, SettingsRow } from "./layout";

/** The name a host gets from a destination unless the person gives one:
 *  an IP address whole, otherwise the host's first label. */
export function defaultName(destination: string): string {
  let host = destination
    .trim()
    .replace(/^ssh:\/\//, "")
    .replace(/\/$/, "");
  host = host.slice(host.lastIndexOf("@") + 1);
  const bracketed = /^\[([^\]]*)\]/.exec(host);
  if (bracketed) return bracketed[1];
  // a single colon separates a port; several make an IPv6 address
  if ((host.match(/:/g) ?? []).length === 1) host = host.slice(0, host.indexOf(":"));
  if (host.includes(":") || /^\d+(\.\d+){3}$/.test(host)) return host;
  return host.split(".")[0];
}

/** A host's state, as the chip at the end of its row says it. */
function stateOf(host: Host): { label: string; ok: boolean } {
  if (host.kind === "local") {
    return host.link.state === "ready" ? { label: "Connected", ok: true } : { label: "Starting", ok: false };
  }
  return { label: "Not connected", ok: false };
}

export function HostsSection({ open }: { open: boolean }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);

  const load = useCallback(
    () =>
      runtime.hosts().then(
        (list) => {
          setHosts(list);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [],
  );
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const servers = (hosts ?? []).filter((h) => h.kind !== "local");

  return (
    <>
      <p className="settings-intro">
        Hosts are the machines Pinrail starts agents on. Add a server you reach with SSH, and its agents appear in
        Pinrail beside the ones on this computer.
      </p>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {hosts ? (
        <SettingsGroup
          caption="Hosts"
          action={
            <button type="button" className="chrome-button settings-caption-action" onClick={() => setAdding(true)}>
              Add a host
            </button>
          }
        >
          {hosts.map((host) => {
            const state = stateOf(host);
            const local = host.kind === "local";
            return (
              <SettingsRow
                key={host.id}
                label={host.name}
                icon={local ? <Laptop size={15} /> : <Server size={15} />}
                description={local ? "Agents run here." : <span className="mono">{host.target}</span>}
              >
                <div className="host-actions">
                  <span className={`host-state ${state.ok ? "is-ok" : ""}`}>{state.label}</span>
                  {local ? null : (
                    <>
                      <button
                        type="button"
                        className="chrome-button"
                        aria-label={`Rename ${host.name}`}
                        onClick={() => setRenaming(host)}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="chrome-button"
                        aria-label={`Remove ${host.name}`}
                        onClick={() => setRemoving(host)}
                      >
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </SettingsRow>
            );
          })}
          {servers.length === 0 ? (
            <div className="hosts-empty">
              No servers yet. <b>Add a host</b> lists the hosts in your SSH config, or takes a destination such as{" "}
              <span className="mono">p@box</span>.
            </div>
          ) : null}
        </SettingsGroup>
      ) : null}
      {adding ? (
        <AddHostDialog
          onAdded={() => {
            setAdding(false);
            void load();
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {renaming ? (
        <RenameHostDialog
          host={renaming}
          onRenamed={() => {
            setRenaming(null);
            void load();
          }}
          onClose={() => setRenaming(null)}
        />
      ) : null}
      {removing ? (
        <RemoveHostDialog
          host={removing}
          onRemoved={() => {
            setRemoving(null);
            void load();
          }}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </>
  );
}

function AddHostDialog({ onAdded, onClose }: { onAdded: () => void; onClose: () => void }) {
  const [config, setConfig] = useState<SshConfigHost[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [name, setName] = useState("");
  // the name follows the pick or the destination until the person types one
  const [named, setNamed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runtime.sshConfigHosts().then(setConfig, () => setConfig([]));
  }, []);

  const pick = (alias: string) => {
    setPicked(alias);
    setTyped("");
    if (!named) setName(alias);
    setProblem(null);
  };
  const type = (value: string) => {
    setTyped(value);
    setPicked(null);
    if (!named) setName(value.trim() ? defaultName(value) : "");
    setProblem(null);
  };

  const target = picked ?? typed.trim();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target || busy) return;
    setBusy(true);
    try {
      await runtime.addHost(target, name.trim() || undefined);
      onAdded();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="add-host-title" className="host-dialog" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="dialog-head">
          <h2 id="add-host-title">Add a host</h2>
        </div>
        <p className="dim">
          Pick a host from your SSH config, or type a destination as you would give it to{" "}
          <span className="mono">ssh</span>.
        </p>
        {config && config.length > 0 ? (
          <div className="host-field">
            <span className="host-field-label" id="ssh-config-label">
              From ~/.ssh/config
            </span>
            <div className="ssh-config-list" role="radiogroup" aria-labelledby="ssh-config-label">
              {config.map((h) => (
                <label key={h.alias} className={`ssh-config-host ${picked === h.alias ? "is-selected" : ""}`}>
                  <input
                    type="radio"
                    name="ssh-config-host"
                    checked={picked === h.alias}
                    disabled={h.added}
                    onChange={() => pick(h.alias)}
                  />
                  <span className="ssh-config-text">
                    <span className="ssh-config-alias">{h.alias}</span>
                    {h.hostname || h.user ? (
                      <span className="ssh-config-where mono">{[h.hostname, h.user].filter(Boolean).join(" · ")}</span>
                    ) : null}
                  </span>
                  {h.added ? <span className="ssh-config-added">Added</span> : null}
                </label>
              ))}
            </div>
          </div>
        ) : null}
        <label className="host-field">
          <span className="host-field-label">{config && config.length > 0 ? "Or a destination" : "Destination"}</span>
          <input
            className="settings-input mono"
            placeholder="user@host or user@host:2222"
            value={typed}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(e) => type(e.target.value)}
          />
        </label>
        <label className="host-field">
          <span className="host-field-label">Name</span>
          <input
            className="settings-input"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setNamed(e.target.value !== "");
              setProblem(null);
            }}
          />
        </label>
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
        <div className="dialog-actions">
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="chrome-button button-primary" disabled={!target || busy}>
            Add host
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function RenameHostDialog({ host, onRenamed, onClose }: { host: Host; onRenamed: () => void; onClose: () => void }) {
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

function RemoveHostDialog({ host, onRemoved, onClose }: { host: Host; onRemoved: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const remove = async () => {
    try {
      await runtime.removeHost(host.id);
      onRemoved();
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  return (
    <Dialog labelledBy="remove-host-title" className="host-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="remove-host-title">Remove {host.name}?</h2>
      </div>
      <p className="dim">
        Pinrail forgets this host. Nothing on the server changes. Sessions that ran on it stay in Pinrail, and you can
        add the host again later.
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
