import { useEffect, useRef, useState } from "react";
import { agentOf } from "@pinrail/agent-icons";
import { api, errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { sessionLabel } from "../../../lib/sessions";
import { shellLabel } from "../../../lib/shells";
import { Dialog } from "../../Dialog";
import { installProgress } from "./format";
import { useHostsEvery } from "./polling";

/** The dialog's verb, and what it says while it works, for what a server's
 *  install needs. */
const INSTALL_WORDS = {
  needed: ["Install", "Installing…"],
  upgrade: ["Upgrade", "Upgrading…"],
  current: ["Reinstall", "Reinstalling…"],
} as const;

/** Asks before Pinrail installs, reinstalls or upgrades its programs on a server, and
 *  says what it puts where. While it installs, it shows how far it got. */
export function InstallDialog({ host, onDone }: { host: Host; onDone: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // what the dialog opened for: the host's state says installing once it runs
  const [kind] = useState<keyof typeof INSTALL_WORDS>(() =>
    host.link.install === "upgrade" || host.link.install === "current" ? host.link.install : "needed",
  );
  const [verb, doing] = INSTALL_WORDS[kind];

  // the install reports where it is through the host's state
  useHostsEvery(busy ? 500 : null);
  const progress = busy ? installProgress(host) : null;

  const install = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await runtime.installHost(host.id);
      onDone();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="install-host-title" className="host-dialog" initialFocus={cancel} onClose={onDone}>
      <div className="dialog-head">
        <h2 id="install-host-title">
          {verb} Pinrail on {host.name}?
        </h2>
      </div>
      {verb !== "Install" ? (
        <p className="dim">
          This replaces <span className="mono">pinrail-host</span> and the <span className="mono">pinrail</span> command
          in <span className="mono">~/.local/share/pinrail/bin</span> with those of this app. Agents on the server keep
          running.
        </p>
      ) : (
        <p className="dim">
          This puts <span className="mono">pinrail-host</span> and the <span className="mono">pinrail</span> command in{" "}
          <span className="mono">~/.local/share/pinrail/bin</span> and links <span className="mono">pinrail</span> into{" "}
          <span className="mono">~/.local/bin</span>. Pinrail needs them to start agents on the server.
        </p>
      )}
      {progress ? (
        <div className="host-install-progress" role="status">
          <span>{progress.text}</span>
          <progress
            aria-label={progress.text}
            max={1}
            {...(progress.share === null ? {} : { value: progress.share })}
          />
        </div>
      ) : null}
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onDone}>
          {busy ? "Close" : "Cancel"}
        </button>
        <button type="button" className="chrome-button button-primary" disabled={busy} onClick={() => void install()}>
          {busy ? doing : verb}
        </button>
      </div>
    </Dialog>
  );
}

/** What runs on the server `host`, by name: its agents' sessions, and the
 *  person's own terminals. */
async function runningOn(host: string): Promise<{ agents: string[]; terminals: string[] }> {
  const [{ runs }, { sessions }, shells] = await Promise.all([
    runtime.runs({ state: "live" }),
    api.sessions({ running: "true", limit: "500" }),
    runtime.shells(),
  ]);
  return {
    agents: runs
      .filter((run) => run.host === host)
      .map((run) => {
        const session = sessions.find((s) => s.agent === run.session?.agent && s.id === run.session.id);
        return session ? sessionLabel(session) : `${agentOf(run.agent)?.label ?? run.agent} session`;
      }),
    terminals: shells.filter((shell) => shell.host === host).map(shellLabel),
  };
}

/** Asks before Pinrail is deleted from a server, and names what stops. */
export function UninstallDialog({ host, onDone }: { host: Host; onDone: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [running, setRunning] = useState<{ agents: string[]; terminals: string[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    runningOn(host.id).then(setRunning, (e: unknown) => setProblem(errorMessage(e)));
  }, [host.id]);

  const uninstall = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await runtime.uninstallHost(host.id);
      onDone();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  };

  const stops = running
    ? [
        ...running.agents.map((name) => ({ name, kind: "Agent" })),
        ...running.terminals.map((name) => ({ name, kind: "Terminal" })),
      ]
    : [];
  return (
    <Dialog labelledBy="uninstall-host-title" className="host-dialog" initialFocus={cancel} onClose={onDone}>
      <div className="dialog-head">
        <h2 id="uninstall-host-title">Uninstall Pinrail from {host.name}?</h2>
      </div>
      <p className="dim">
        This disconnects the agents on the server from Pinrail, and deletes <span className="mono">pinrail-host</span>,
        the <span className="mono">pinrail</span> command and its copies of the files you attached to sessions. The
        server stays in the list, and its sessions stay in Pinrail.
      </p>
      {stops.length ? (
        <div className="host-stops">
          <p>These agents and terminals will stop:</p>
          <ul>
            {stops.map(({ name, kind }, i) => (
              <li key={i}>
                <span>{name}</span>
                <small>{kind}</small>
              </li>
            ))}
          </ul>
        </div>
      ) : running ? (
        <p className="dim">No agents or terminals run on it now.</p>
      ) : null}
      {host.link.probe?.linger ? (
        <p className="dim">
          Lingering stays on for {host.link.probe.user}. To turn it off, run{" "}
          <span className="mono">loginctl disable-linger</span> on the server.
        </p>
      ) : null}
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onDone}>
          {busy ? "Close" : "Cancel"}
        </button>
        <button
          type="button"
          className="chrome-button button-danger"
          disabled={busy || running === null}
          onClick={() => void uninstall()}
        >
          {busy ? "Uninstalling…" : "Uninstall"}
        </button>
      </div>
    </Dialog>
  );
}
