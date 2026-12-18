// Settings › Hosts: this computer and the servers the person added, with
// their login states, and Add a host, Log in, Rename and Remove.

import { Laptop, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../api/client";
import { runtime, type Host, type HostAgent, type SshConfigHost } from "../../api/runtime";
import { Dialog } from "../Dialog";
import { TerminalPane } from "../terminal/TerminalPane";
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

/** How often the hosts are read again while the section is open. */
const REFRESH_MS = 3_000;

/** A host's state, as the chip at the end of its row says it. */
function stateOf(host: Host): { label: string; ok: boolean } {
  if (host.kind === "local") {
    return host.link.state === "ready" ? { label: "Connected", ok: true } : { label: "Starting", ok: false };
  }
  switch (host.link.connection?.state) {
    case "ready":
      return { label: "Connected", ok: true };
    case "connecting":
      return { label: "Connecting…", ok: false };
    case "reconnecting":
      return { label: "Reconnecting", ok: false };
    case "incompatible":
      return { label: "Upgrade needed", ok: false };
  }
  switch (host.link.state) {
    case "logged_in":
      return { label: "Logged in", ok: true };
    case "login_needed":
      return { label: "Log in needed", ok: false };
    case "unreachable":
      return { label: "Unreachable", ok: false };
    default:
      return { label: "Checking…", ok: false };
  }
}

/** Why the link to the server's host is down, and when Pinrail tries
 *  again, while it reconnects. */
function reconnecting(host: Host): string | null {
  const connection = host.link.connection;
  if (connection?.state !== "reconnecting") return null;
  const reason = connection.reason ?? "";
  const why = reason ? ` ${sentence(reason.charAt(0).toUpperCase() + reason.slice(1))}` : "";
  const seconds = Math.max(1, Math.round(connection.next_in ?? 0));
  return `The connection to the server dropped.${why} Pinrail tries again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
}

/** Whether the server needs the person to log in. */
const needsLogin = (host: Host) => host.link.state === "login_needed" || host.link.state === "unreachable";

/** What ssh said, ending as a sentence ends. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** What the probe found on a server, as one line: its system, its agents
 *  and whether Pinrail is installed; or why Pinrail cannot run there. */
function facts(host: Host): { text: string; problem: boolean } | null {
  const { probe, probe_error } = host.link;
  if (probe_error) return { text: probe_error, problem: true };
  if (!probe) return null;
  if (!probe.supported) {
    return {
      text: `${probe.system} ${probe.arch} is not supported. Pinrail runs on Linux and macOS, on x86-64 and arm64.`,
      problem: true,
    };
  }
  const agents = probe.agents.length ? probe.agents.map((a) => a.label).join(", ") : "No agents found";
  const pinrail = probe.host_version ? `Pinrail ${probe.host_version}` : "Pinrail is not installed";
  return { text: [`${systemName(probe.system)} ${probe.arch}`, agents, pinrail].join(" · "), problem: false };
}

/** When Pinrail is installed but the login shell finds another pinrail, or
 *  none, the line to add to the shell profile; agents started outside
 *  Pinrail need it for their hooks. */
function pathHint(host: Host): boolean {
  const probe = host.link.probe;
  if (!probe?.host_version) return false;
  const ours = [`${probe.home}/.local/bin/pinrail`, `${probe.home}/.local/share/pinrail/bin/pinrail`];
  return !probe.pinrail_path || !ours.includes(probe.pinrail_path);
}

/** A system's usual name: macOS for Darwin. */
/** Whether the server stops its agents when the person logs out of it:
 *  lingering is off, and Pinrail could not turn it on. */
const stopsAtLogout = (host: Host) => host.link.probe?.linger === false && !!host.link.probe.host_version;

const systemName = (system: string) => (system === "Darwin" ? "macOS" : system);

/** When Pinrail tries the server again, in words. */
function nextTry(seconds: number | undefined): string {
  if (seconds === undefined) return "";
  if (seconds < 60) return " Pinrail tries again in under a minute.";
  const minutes = Math.round(seconds / 60);
  return ` Pinrail tries again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

export function HostsSection({ open }: { open: boolean }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);
  const [loggingIn, setLoggingIn] = useState<Host | null>(null);
  const [installing, setInstalling] = useState<Host | null>(null);
  const [agentsOf, setAgentsOf] = useState<Host | null>(null);
  // a server just added goes on to the install once it is logged in to
  const added = useRef<string | null>(null);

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
    if (!open) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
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
                note={
                  local ? undefined : needsLogin(host) && host.link.message ? (
                    <span className="host-problem">
                      {sentence(host.link.message)}
                      {nextTry(host.link.next_try_in)}
                    </span>
                  ) : reconnecting(host) ? (
                    <span className="host-problem">{reconnecting(host)}</span>
                  ) : host.link.state === "logged_in" && facts(host) ? (
                    <span className="host-notes">
                      <span className={facts(host)!.problem ? "host-problem is-danger" : "host-facts"}>
                        {facts(host)!.text}
                      </span>
                      {pathHint(host) ? (
                        <span className="host-problem">
                          Your login shell does not find <span className="mono">pinrail</span>. Add{" "}
                          <span className="mono">export PATH="$HOME/.local/bin:$PATH"</span> to your shell profile, so
                          that agents you start yourself can report to Pinrail.
                        </span>
                      ) : null}
                      {stopsAtLogout(host) ? (
                        <span className="host-problem">
                          Agents on {host.name} stop when you log out of it. Run{" "}
                          <span className="mono">sudo loginctl enable-linger {host.link.probe!.user}</span> on{" "}
                          {host.name} to keep them running.
                        </span>
                      ) : null}
                    </span>
                  ) : undefined
                }
              >
                <div className="host-actions">
                  <span className={`host-state ${state.ok ? "is-ok" : ""}`}>{state.label}</span>
                  {local ? null : (
                    <>
                      {needsLogin(host) ? (
                        <button
                          type="button"
                          className="chrome-button button-primary"
                          aria-label={`Log in to ${host.name}`}
                          onClick={() => setLoggingIn(host)}
                        >
                          Log in
                        </button>
                      ) : null}
                      {host.link.state === "logged_in" && host.link.install === "installing" ? (
                        <button type="button" className="chrome-button" disabled>
                          Installing…
                        </button>
                      ) : host.link.state === "logged_in" &&
                        (host.link.install === "needed" || host.link.install === "upgrade") ? (
                        <button
                          type="button"
                          className="chrome-button button-primary"
                          aria-label={`${host.link.install === "needed" ? "Install Pinrail on" : "Upgrade Pinrail on"} ${host.name}`}
                          onClick={() => setInstalling(host)}
                        >
                          {host.link.install === "needed" ? "Install" : "Upgrade"}
                        </button>
                      ) : null}
                      {host.link.connection?.state === "ready" ? (
                        <button
                          type="button"
                          className="chrome-button"
                          aria-label={`Agents on ${host.name}`}
                          onClick={() => setAgentsOf(host)}
                        >
                          Agents
                        </button>
                      ) : null}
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
          onAdded={(host) => {
            setAdding(false);
            void load();
            // a server that a key does not log in to opens its login at once,
            // and the install follows, as it does for one a key logs in to
            added.current = host.id;
            if (needsLogin(host)) setLoggingIn(host);
            else if (host.link.install === "needed") setInstalling(host);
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
      {loggingIn ? (
        <LoginDialog
          host={loggingIn}
          onDone={(loggedIn) => {
            setLoggingIn(null);
            void load();
            if (loggedIn?.id === added.current && loggedIn.link.install === "needed") setInstalling(loggedIn);
          }}
        />
      ) : null}
      {installing ? (
        <InstallDialog
          host={installing}
          onDone={() => {
            setInstalling(null);
            void load();
          }}
        />
      ) : null}
      {agentsOf ? <HostAgentsDialog host={agentsOf} onClose={() => setAgentsOf(null)} /> : null}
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

function AddHostDialog({ onAdded, onClose }: { onAdded: (host: Host) => void; onClose: () => void }) {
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
      // logging in with a key, or finding that a login is needed
      onAdded(await runtime.checkHost(host.id));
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
            {busy ? "Connecting…" : "Add host"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** What each state of an agent on a server is called. */
const AGENT_STATE: Record<HostAgent["state"], string> = {
  connected: "Connected",
  outdated: "Outdated",
  absent: "Not connected",
  theirs: "Has its own skill",
};

/** The agents found on a server, each with the state of its connection to
 *  Pinrail and Connect, Update or Disconnect, as Settings › Agents shows
 *  those of this computer. Connecting writes the app's skill and the hooks
 *  that report the agent's status on the server. */
function HostAgentsDialog({ host, onClose }: { host: Host; onClose: () => void }) {
  const [agents, setAgents] = useState<HostAgent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the agent whose change is on its way
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    runtime.hostAgents(host.id).then(setAgents, (e: unknown) => setProblem(errorMessage(e)));
  }, [host.id]);

  const change = async (agent: HostAgent, connect: boolean) => {
    setBusy(agent.id);
    setProblem(null);
    try {
      setAgents(
        await (connect ? runtime.connectHostAgent(host.id, agent.id) : runtime.disconnectHostAgent(host.id, agent.id)),
      );
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const found = agents?.filter((a) => a.found) ?? [];
  return (
    <Dialog labelledBy="host-agents-title" className="host-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id="host-agents-title">Agents on {host.name}</h2>
      </div>
      <p className="dim">
        A connected agent reports its status to Pinrail and has the Pinrail skill, also when you start it yourself over
        SSH.
      </p>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {agents === null && !problem ? <p className="dim">Reading the server's agents…</p> : null}
      {agents && found.length === 0 ? <p className="dim">No agents were found on the server.</p> : null}
      {found.length ? (
        <ul className="host-agents" aria-label={`Agents on ${host.name}`}>
          {found.map((agent) => (
            <li key={agent.id} className="host-agent" data-testid={`host-agent-${agent.id}`}>
              <div className="host-agent-text">
                <span className="host-agent-name">{agent.name}</span>
                <span className="mono dim">{agent.skill}</span>
              </div>
              <span className={`host-state ${agent.state === "connected" ? "is-ok" : ""}`}>
                {AGENT_STATE[agent.state]}
              </span>
              {agent.state === "theirs" ? null : agent.state === "absent" ? (
                <button
                  type="button"
                  className="chrome-button button-primary"
                  aria-label={`Connect ${agent.name}`}
                  disabled={busy !== null}
                  onClick={() => void change(agent, true)}
                >
                  Connect
                </button>
              ) : (
                <>
                  {agent.state === "outdated" ? (
                    <button
                      type="button"
                      className="chrome-button button-primary"
                      aria-label={`Update ${agent.name}`}
                      disabled={busy !== null}
                      onClick={() => void change(agent, true)}
                    >
                      Update
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="chrome-button"
                    aria-label={`Disconnect ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, false)}
                  >
                    Disconnect
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Done
        </button>
      </div>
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

/** A terminal running ssh, where the person answers what the server asks.
 *  It closes once the server is logged in. Closing it first stops the
 *  login, so that no prompt is left waiting. */
function LoginDialog({ host, onDone }: { host: Host; onDone: (loggedIn?: Host) => void }) {
  const [terminal, setTerminal] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    runtime.loginHost(host.id).then(
      (opened) => setTerminal(opened.terminal),
      (e: unknown) => setProblem(errorMessage(e)),
    );
  }, [host.id]);

  // the login ends when ssh exits; the server is then checked at once
  useEffect(() => {
    if (!terminal) return;
    const timer = setInterval(() => {
      void runtime.hosts().then((hosts) => {
        const now = hosts.find((h) => h.id === host.id);
        if (now?.link.state === "logged_in") onDone(now);
      });
    }, 1_000);
    return () => clearInterval(timer);
  }, [terminal, host.id, onDone]);

  const close = () => {
    void runtime.stopLogin(host.id).catch(() => {});
    onDone();
  };

  return (
    <Dialog
      labelledBy="login-host-title"
      className="host-dialog host-login-dialog"
      onClose={close}
      closeOnBackdrop={false}
    >
      <div className="dialog-head">
        <h2 id="login-host-title">Log in to {host.name}</h2>
      </div>
      <p className="dim">
        Answer what <span className="mono">ssh</span> asks, such as a password or a two-factor code. Pinrail keeps the
        connection open, so you log in once.
      </p>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {terminal ? (
        <div className="host-login-terminal">
          <TerminalPane terminal={terminal} autoFocus />
        </div>
      ) : null}
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={close}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

/** Megabytes, to one decimal. */
const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1);

/** What an install is doing, in words, with the share done when it is
 *  known. */
export function installProgress(host: Host): { text: string; share: number | null } {
  const progress = host.link.progress;
  const amount = (done = 0, total = 0) =>
    total ? ` · ${megabytes(done)} of ${megabytes(total)} MB` : done ? ` · ${megabytes(done)} MB` : "";
  const share = progress?.total ? Math.min(1, (progress.done ?? 0) / progress.total) : null;
  switch (progress?.stage) {
    case "downloading":
      return { text: `Downloading Pinrail${amount(progress.done, progress.total)}`, share };
    case "copying":
      return { text: `Copying to ${host.name}${amount(progress.done, progress.total)}`, share };
    case "checking":
      return { text: `Checking the programs on ${host.name}…`, share: null };
    case "probing":
      return { text: `Reading what ${host.name} has now…`, share: null };
    default:
      return { text: "Preparing the programs…", share: null };
  }
}

/** Asks before Pinrail installs or upgrades its programs on a server, and
 *  says what it puts where. While it installs, it shows how far it got. */
function InstallDialog({ host, onDone }: { host: Host; onDone: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState<Host>(host);
  const upgrade = host.link.install === "upgrade";

  // the install reports where it is through the host's state
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => {
      void runtime.hosts().then((hosts) => {
        const found = hosts.find((h) => h.id === host.id);
        if (found) setNow(found);
      });
    }, 500);
    return () => clearInterval(timer);
  }, [busy, host.id]);
  const progress = busy ? installProgress(now) : null;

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
          {upgrade ? "Upgrade" : "Install"} Pinrail on {host.name}?
        </h2>
      </div>
      {upgrade ? (
        <p className="dim">
          This replaces <span className="mono">pinrail-host</span> and the <span className="mono">pinrail</span> command
          in <span className="mono">~/.local/share/pinrail/bin</span> with the version of this app.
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
          {busy ? (upgrade ? "Upgrading…" : "Installing…") : upgrade ? "Upgrade" : "Install"}
        </button>
      </div>
    </Dialog>
  );
}
