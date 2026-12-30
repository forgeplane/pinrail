import { useEffect, useRef, useState } from "react";
import { agentOf } from "@pinrail/agent-icons";
import { api, errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { sessionLabel } from "../../../lib/sessions";
import { shellLabel } from "../../../lib/shells";
import { Dialog } from "../../Dialog";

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
        This disconnects the agents on the host from Pinrail, and deletes <span className="mono">pinrail-host</span>,
        the <span className="mono">pinrail</span> command and its copies of the files you attached to sessions. The host
        stays in the list, and its sessions stay in Pinrail.
      </p>
      <p className="dim">
        Files that agents made in chats are not deleted. They stay on the host, in{" "}
        <span className="mono">
          {host.link.probe?.system === "Windows"
            ? "%LOCALAPPDATA%\\dev.pinrail.desktop\\host\\chats"
            : "~/.local/share/pinrail/host/chats"}
        </span>
        .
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
          <span className="mono">loginctl disable-linger</span> on the host.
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
