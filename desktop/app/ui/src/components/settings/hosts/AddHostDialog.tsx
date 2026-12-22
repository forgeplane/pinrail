import { Check, Circle, KeyRound, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type SshConfigHost } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { AddHostHead, type AddMode } from "./AddHostHead";
import { PairHostDialog } from "./PairHostDialog";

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
  // a pairing link pasted where a destination goes
  const [link, setLink] = useState("");
  if (mode === "code") return <PairHostDialog link={link} onPaired={onAdded} onClose={onClose} onMode={setMode} />;
  return (
    <SshHostDialog
      onAdded={onAdded}
      onClose={onClose}
      onMode={setMode}
      onLink={(pasted) => {
        setLink(pasted);
        setMode("code");
      }}
    />
  );
}

/** Where checking a destination before it is added stands. */
type Trial =
  | { state: "checking" }
  | { state: "unreachable"; message: string }
  | { state: "login_needed"; message?: string }
  | { state: "logged_in" };

/** Add a server reached with SSH: one field takes a destination, a host
 *  of the SSH config, or a pairing link, which opens Pair with a code.
 *  Add checks that the server is reached first, and adds it only then,
 *  unless the person chooses Add it anyway. */
function SshHostDialog({
  onAdded,
  onClose,
  onMode,
  onLink,
}: {
  onAdded: (host: Host) => void;
  onClose: () => void;
  onMode: (mode: AddMode) => void;
  onLink: (link: string) => void;
}) {
  const [config, setConfig] = useState<SshConfigHost[] | null>(null);
  const [typed, setTyped] = useState("");
  const [trial, setTrial] = useState<Trial | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runtime.sshConfigHosts().then(setConfig, () => setConfig([]));
  }, []);

  const type = (value: string) => {
    if (value.trim().startsWith("pinrail://")) {
      onLink(value.trim());
      return;
    }
    setTyped(value);
    setTrial(null);
    setProblem(null);
  };

  const target = typed.trim();
  const add = async () => {
    try {
      const host = await runtime.addHost(target);
      // logging in with a key, or finding that a login is needed; the page
      // shows what a check that fails found
      onAdded(await runtime.checkHost(host.id).catch(() => host));
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target || busy) return;
    setBusy(true);
    setProblem(null);
    setTrial({ state: "checking" });
    try {
      const found = await runtime.tryHost(target);
      if (found.state === "unreachable") {
        setTrial({ state: "unreachable", message: found.message ?? "" });
        setBusy(false);
        return;
      }
      setTrial(
        found.state === "logged_in" ? { state: "logged_in" } : { state: "login_needed", message: found.message },
      );
      await add();
    } catch (e) {
      setTrial(null);
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };

  const lower = target.toLowerCase();
  const matching = (config ?? []).filter(
    (h) => !lower || h.alias.toLowerCase().includes(lower) || h.hostname?.toLowerCase().includes(lower),
  );

  return (
    <Dialog labelledBy="add-host-title" className="host-dialog add-host-dialog" onClose={onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <AddHostHead mode="ssh" onMode={onMode} disabled={busy} />
        <label className="host-field">
          <span className="host-field-label">Destination</span>
          <input
            className="settings-input mono"
            placeholder="user@host, a host from ~/.ssh/config, or a pairing link"
            value={typed}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
            disabled={busy}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        {matching.length > 0 && !trial ? (
          <div className="host-field">
            <span className="host-field-label" id="ssh-config-label">
              From ~/.ssh/config
            </span>
            <div className="ssh-config-list" role="listbox" aria-labelledby="ssh-config-label">
              {matching.map((h) => (
                <button
                  key={h.alias}
                  type="button"
                  role="option"
                  aria-selected={typed === h.alias}
                  className={`ssh-config-host ${typed === h.alias ? "is-selected" : ""}`}
                  disabled={h.added}
                  onClick={() => type(h.alias)}
                >
                  <span className="ssh-config-text">
                    <span className="ssh-config-alias">{h.alias}</span>
                    {h.hostname || h.user ? (
                      <span className="ssh-config-where mono">{[h.hostname, h.user].filter(Boolean).join(" · ")}</span>
                    ) : null}
                  </span>
                  {h.added ? <span className="ssh-config-added">Added</span> : null}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {trial ? <TrialSteps trial={trial} /> : null}
        {problem ? <p className="notice notice-danger">{problem}</p> : null}
        <div className="dialog-actions">
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          {trial?.state === "unreachable" ? (
            <button
              type="button"
              className="chrome-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void add();
              }}
            >
              Add it anyway
            </button>
          ) : null}
          <button type="submit" className="chrome-button button-primary" disabled={!target || busy}>
            {busy ? "Checking…" : trial?.state === "unreachable" ? "Check again" : "Add"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The first two setup steps, as a check before adding finds them. */
function TrialSteps({ trial }: { trial: Trial }) {
  const reached = trial.state === "checking" ? "pending" : trial.state === "unreachable" ? "failed" : "done";
  const login =
    trial.state === "logged_in"
      ? "done"
      : trial.state === "login_needed"
        ? "warn"
        : trial.state === "unreachable"
          ? "pending"
          : "pending";
  const row = (mark: string, name: string, text: string) => (
    <div className={`host-step is-${mark}`}>
      <span className="host-step-mark" aria-hidden="true">
        {mark === "done" ? (
          <Check size={13} />
        ) : mark === "failed" ? (
          <X size={13} />
        ) : mark === "warn" ? (
          <KeyRound size={13} />
        ) : (
          <Circle size={9} />
        )}
      </span>
      <span className="host-step-name">{name}</span>
      <span className="host-step-text">{text}</span>
    </div>
  );
  return (
    <div className="host-steps host-trial" aria-live="polite">
      {row(
        reached,
        "Reached",
        trial.state === "checking"
          ? "Checking…"
          : trial.state === "unreachable"
            ? trial.message
            : "It answers over SSH",
      )}
      {row(
        login,
        "Logged in",
        trial.state === "logged_in"
          ? "With your SSH key"
          : trial.state === "login_needed"
            ? "It asks for a password or a code. You log in once it is added."
            : trial.state === "unreachable"
              ? "Waits for the step before"
              : "Checking…",
      )}
    </div>
  );
}
