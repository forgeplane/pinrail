import { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type SshConfigHost } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { AddHostHead, type AddMode } from "./AddHostHead";
import { PairHostDialog } from "./PairHostDialog";
import { defaultName } from "./format";

export function AddHostDialog({
  mode: first = "ssh",
  onAdded,
  onClose,
}: {
  mode?: AddMode;
  onAdded: (host: Host) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<AddMode>(first);
  if (mode === "code") return <PairHostDialog onPaired={onAdded} onClose={onClose} onMode={setMode} />;
  return <SshHostDialog onAdded={onAdded} onClose={onClose} onMode={setMode} />;
}

function SshHostDialog({
  onAdded,
  onClose,
  onMode,
}: {
  onAdded: (host: Host) => void;
  onClose: () => void;
  onMode: (mode: AddMode) => void;
}) {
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
      const host = await runtime.addHost(target, name.trim() || undefined);
      // logging in with a key, or finding that a login is needed; the row
      // shows what a check that fails found
      onAdded(await runtime.checkHost(host.id).catch(() => host));
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="add-host-title" className="host-dialog add-host-dialog" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <AddHostHead mode="ssh" onMode={onMode} disabled={busy} />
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
            {busy ? "Connecting…" : "Add host"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
