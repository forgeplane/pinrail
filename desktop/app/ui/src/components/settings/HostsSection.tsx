// Settings › Hosts: this computer and the servers the person added, with
// SSH or by pairing with a code. Each row has the host's state, a box for
// each problem with the button that fixes it, the agents on a connected
// server in a section that folds, and Rename, Direct connection, Reinstall
// Pinrail, Uninstall Pinrail and Remove in a menu.

import { Laptop, MoreHorizontal, Network, PackageX, Pencil, Plus, RefreshCw, Server, Trash2 } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { agentOf } from "@pinrail/agent-icons";
import { api, errorMessage } from "../../api/client";
import { CopyButton } from "../CopyButton";
import {
  runtime,
  type Host,
  type HostAgent,
  type HostDevice,
  type HostDirect,
  type HostNetwork,
  type SshConfigHost,
} from "../../api/runtime";
import { stamp } from "../../lib/format";
import { sessionLabel } from "../../lib/sessions";
import { shellLabel } from "../../lib/shells";
import { Dialog } from "../Dialog";
import { PopoverMenu } from "../PopoverMenu";
import { TerminalPane } from "../terminal/TerminalPane";
import { Segmented } from "./controls";
import { SettingsGroup } from "./layout";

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

type Tone = "ok" | "warn" | "danger" | "neutral";

/** A host's state, as its row's state column says it, with when Pinrail
 *  tries again where it does. */
function stateOf(host: Host): { label: string; tone: Tone; detail?: string } {
  if (host.kind === "local") {
    return host.link.state === "ready" ? { label: "Connected", tone: "ok" } : { label: "Starting", tone: "neutral" };
  }
  if (host.link.state === "logged_in" && host.link.install === "installing") {
    return { label: "Installing Pinrail", tone: "neutral" };
  }
  if (host.link.state === "logged_in" && host.link.install === "uninstalling") {
    return { label: "Uninstalling Pinrail", tone: "neutral" };
  }
  if (host.link.duplicate_of) return { label: "Already added", tone: "warn" };
  const connection = host.link.connection;
  switch (connection?.state) {
    case "ready":
      return { label: "Connected", tone: "ok", detail: routeOf(connection) };
    case "connecting":
      return { label: "Connecting…", tone: "neutral" };
    case "reconnecting":
      return { label: "Reconnecting", tone: "warn", detail: retryIn(connection.next_in) };
    case "incompatible":
      return { label: "Upgrade needed", tone: "warn" };
    case "taken_over":
      return { label: "In use by another computer", tone: "warn" };
    case "unpaired":
      return { label: "No longer paired", tone: "warn" };
  }
  switch (host.link.state) {
    case "paired":
      return { label: "Connecting…", tone: "neutral" };
    case "logged_in":
      return { label: "Logged in", tone: "ok" };
    case "login_needed":
      return { label: "Log in needed", tone: "warn", detail: retryIn(host.link.next_try_in) };
    case "unreachable":
      return { label: "Unreachable", tone: "danger", detail: retryIn(host.link.next_try_in) };
    default:
      return { label: "Checking…", tone: "neutral" };
  }
}

/** How a connected server is reached, as its state's second line says. */
function routeOf(connection: NonNullable<Host["link"]["connection"]>): string | undefined {
  if (connection.route === "ssh") return "Over SSH";
  if (connection.route !== "direct") return undefined;
  return connection.network === "tailscale" ? "Direct over Tailscale" : "Direct";
}

/** The network of an address typed by hand, as the host tells its own
 *  apart, or none for one that is not an IP address. */
export function typedNetwork(address: string): HostNetwork | undefined {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (v4.slice(1).some((part) => Number(part) > 255)) return undefined;
    if (a === 127) return undefined;
    if (a === 100 && b >= 64 && b < 128) return "tailscale";
    if (a === 10 || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) return "lan";
    return "other";
  }
  if (!address.includes(":") || !/^[0-9a-fA-F:]+$/.test(address)) return undefined;
  const first = address.toLowerCase();
  if (first.startsWith("fd7a:115c:a1e0:")) return "tailscale";
  if (/^f[cd][0-9a-f]{0,2}:/.test(first)) return "lan";
  if (first === "::1") return undefined;
  return "other";
}

/** What an address's network is called. */
const NETWORK_NAMES: Record<HostNetwork, string> = {
  tailscale: "Tailscale",
  lan: "Local network",
  other: "Public address",
};

/** Why the link to the server's host is down, while it reconnects. */
function reconnecting(host: Host): string | null {
  const connection = host.link.connection;
  if (connection?.state !== "reconnecting") return null;
  const reason = connection.reason ?? "";
  return reason ? `The connection to the server dropped: ${sentence(reason)}` : "The connection to the server dropped.";
}

/** How long Try again shows that it checks, at least. */
const TRYING_SHOWS_MS = 800;

/** Whether the server needs the person to log in. */
const needsLogin = (host: Host) => host.link.state === "login_needed";

/** What ssh said, ending as a sentence ends. */
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The end of what ssh said, after its last colon, as the reason in a
 *  sentence: "connection refused" from `ssh: connect to host pi port 22:
 *  Connection refused`. */
function sshReason(message: string): string {
  const line = message.trim().split("\n")[0];
  const reason = line
    .slice(line.lastIndexOf(": ") + 1)
    .trim()
    .replace(/[.!?]$/, "");
  return /^[A-Z][a-z]/.test(reason) ? reason.charAt(0).toLowerCase() + reason.slice(1) : reason;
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
function retryIn(seconds: number | undefined): string | undefined {
  if (seconds === undefined) return undefined;
  if (seconds < 60) return "Tries again in under a minute";
  const minutes = Math.round(seconds / 60);
  return `Tries again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

export function HostsSection({ open }: { open: boolean }) {
  const [hosts, setHosts] = useState<Host[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // the Pair with a code dialog, for a server that no longer pairs this computer
  const [pairingAgain, setPairingAgain] = useState(false);
  const [renaming, setRenaming] = useState<Host | null>(null);
  const [directing, setDirecting] = useState<Host | null>(null);
  const [removing, setRemoving] = useState<Host | null>(null);
  // the servers whose login is open in their rows
  const [loggingIn, setLoggingIn] = useState<string[]>([]);
  const [installing, setInstalling] = useState<Host | null>(null);
  const [uninstalling, setUninstalling] = useState<Host | null>(null);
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

  const logIn = (host: Host) => setLoggingIn((open) => [...open.filter((id) => id !== host.id), host.id]);
  const loginDone = (id: string, loggedIn?: Host) => {
    setLoggingIn((open) => open.filter((other) => other !== id));
    void load();
    if (loggedIn && id === added.current && loggedIn.link.install === "needed") setInstalling(loggedIn);
  };

  const servers = (hosts ?? []).filter((h) => h.kind !== "local");

  return (
    <>
      <p className="settings-intro">
        Hosts are the machines Pinrail starts agents on. Add a server you reach with SSH, or pair one with a code, and
        its agents appear in Pinrail beside the ones on this computer. Connect an agent on a server to see its status in
        Pinrail.
      </p>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      {hosts ? (
        <SettingsGroup
          caption="Hosts"
          action={
            <button type="button" className="chrome-button settings-caption-action" onClick={() => setAdding(true)}>
              <Plus size={13} /> Add a host
            </button>
          }
        >
          {hosts.map((host) => (
            <HostRow
              key={host.id}
              host={host}
              loggingIn={loggingIn.includes(host.id)}
              onLogIn={() => logIn(host)}
              onLoginDone={(loggedIn) => loginDone(host.id, loggedIn)}
              onInstall={() => setInstalling(host)}
              onUninstall={() => setUninstalling(host)}
              onTryAgain={() => runtime.checkHost(host.id).then(load, (e: unknown) => setError(errorMessage(e)))}
              onTakeOver={() =>
                void runtime.takeOverHost(host.id).then(load, (e: unknown) => setError(errorMessage(e)))
              }
              onReconnect={() =>
                void runtime.reconnectHost(host.id).then(load, (e: unknown) => setError(errorMessage(e)))
              }
              onPairAgain={() =>
                host.kind === "direct"
                  ? setPairingAgain(true)
                  : void runtime.pairHostAgain(host.id).then(load, (e: unknown) => setError(errorMessage(e)))
              }
              onRename={() => setRenaming(host)}
              onDirect={() => setDirecting(host)}
              onRemove={() => setRemoving(host)}
            />
          ))}
          {servers.length === 0 ? (
            <div className="hosts-empty">
              No servers yet. <b>Add a host</b> lists the hosts in your SSH config, takes a destination such as{" "}
              <span className="mono">p@box</span>, or pairs with a server by code.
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
            if (needsLogin(host)) logIn(host);
            else if (host.link.install === "needed") setInstalling(host);
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {pairingAgain ? (
        <AddHostDialog
          mode="code"
          onAdded={() => {
            setPairingAgain(false);
            void load();
          }}
          onClose={() => setPairingAgain(false)}
        />
      ) : null}
      {directing ? (
        <DirectConnectionDialog
          host={directing}
          onClose={() => {
            setDirecting(null);
            void load();
          }}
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
      {installing ? (
        <InstallDialog
          host={installing}
          onDone={() => {
            setInstalling(null);
            void load();
          }}
        />
      ) : null}
      {uninstalling ? (
        <UninstallDialog
          host={uninstalling}
          onDone={() => {
            setUninstalling(null);
            void load();
          }}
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

/** How a host is added: with SSH, or by pairing with a code. */
type AddMode = "ssh" | "code";

/** The head of Add a host, with the choice of how. */
function AddHostHead({
  mode,
  onMode,
  disabled,
}: {
  mode: AddMode;
  onMode: (mode: AddMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="dialog-head add-host-head">
      <h2 id="add-host-title">Add a host</h2>
      <Segmented
        label="How Pinrail reaches the host"
        value={mode}
        options={[
          { value: "ssh", label: "With SSH" },
          { value: "code", label: "Pair with a code" },
        ]}
        disabled={disabled}
        onChange={onMode}
      />
    </div>
  );
}

function AddHostDialog({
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

/** What installs Pinrail on a server to pair with a code, run there. */
const SERVER_INSTALL = "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server";

/** The address a pairing link names, for the host's name until the person
 *  types one. */
export function linkAddress(link: string): string {
  const query = link.trim().split("?")[1] ?? "";
  return new URLSearchParams(query).get("address") ?? "";
}

/** A command to run on the server, with a button that copies it. */
function ServerCommand({ command }: { command: string }) {
  return (
    <span className="server-command">
      <code className="mono">{command}</code>
      <CopyButton text={command} label="Copy the command" ariaLabel={`Copy ${command}`} />
    </span>
  );
}

/** Stops the pairing by code that `unfinished` holds, if any. */
function stopPairing(unfinished: { current: string | null }) {
  const id = unfinished.current;
  unfinished.current = null;
  if (id) void runtime.cancelHostPairing(id).catch(() => {});
}

/** Add a host by pairing with a code: the person runs `pinrail-host
 *  pair-code` on the server and pastes the link it prints. Both sides then
 *  show the same code, and the server is added once the person confirms it
 *  there. */
function PairHostDialog({
  onPaired,
  onClose,
  onMode,
}: {
  onPaired: (host: Host) => void;
  onClose: () => void;
  onMode: (mode: AddMode) => void;
}) {
  const [link, setLink] = useState("");
  const [name, setName] = useState("");
  const [named, setNamed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the pairing that waits for the person at the server
  const [pairing, setPairing] = useState<{ id: string; code: string } | null>(null);
  const paired = useEffectEvent(onPaired);
  // the pairing to stop if the dialog goes away before it ends, also one
  // whose start returns after that
  const unfinished = useRef<string | null>(null);
  const gone = useRef(false);
  const stop = () => stopPairing(unfinished);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopPairing(unfinished);
    };
  }, []);

  useEffect(() => {
    if (!pairing) return;
    let stopped = false;
    void (async () => {
      try {
        for (;;) {
          const now = await runtime.hostPairing(pairing.id);
          if (stopped) return;
          if (now.state === "waiting") continue;
          unfinished.current = null;
          if (now.state === "paired") return paired(now.host);
          setProblem(
            now.state === "refused"
              ? "The server did not confirm the code. Run pinrail-host pair-code there again for a new link."
              : now.message,
          );
          setLink("");
          setPairing(null);
          return;
        }
      } catch (e) {
        if (stopped) return;
        stop();
        setProblem(errorMessage(e));
        setPairing(null);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [pairing]);

  const close = () => {
    stop();
    onClose();
  };
  const changeLink = (value: string) => {
    setLink(value);
    if (!named) setName(linkAddress(value));
    setProblem(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    try {
      const started = await runtime.startHostPairing(link.trim(), name.trim() || undefined);
      unfinished.current = started.id;
      if (gone.current) return stop();
      setPairing({ id: started.id, code: started.code });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="add-host-title" className="host-dialog add-host-dialog" onClose={close}>
      <form onSubmit={(e) => void submit(e)}>
        <AddHostHead mode="code" onMode={onMode} disabled={busy || !!pairing} />
        {pairing ? (
          <>
            <p className="dim">Check that the server shows this code, then confirm it there.</p>
            <p className="pairing-code mono" aria-label="Pairing code">
              {pairing.code}
            </p>
            <p className="pairing-wait dim">Waiting for the server…</p>
            <div className="dialog-actions">
              <button type="button" className="chrome-button" onClick={close}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="dim">
              Pair with a server that this computer reaches directly, such as over Tailscale, without SSH. On the
              server, install Pinrail:
            </p>
            <ServerCommand command={SERVER_INSTALL} />
            <p className="dim">Then run this there, and paste the link it prints:</p>
            <ServerCommand command="pinrail-host pair-code" />
            <label className="host-field">
              <span className="host-field-label">Pairing link</span>
              <input
                className="settings-input mono"
                placeholder="pinrail://pair?…"
                value={link}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                onChange={(e) => changeLink(e.target.value)}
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
              <button type="button" className="chrome-button" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="chrome-button button-primary" disabled={!link.trim() || busy}>
                {busy ? "Connecting…" : "Pair"}
              </button>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}

/** A problem of a server and the button that fixes it, if one does. */
type Problem = {
  tone: "warn" | "danger";
  text: ReactNode;
  /** what ssh said in full, behind Show the SSH error */
  ssh?: string;
  action?: { label: string; name: string; onClick: () => void; busy?: boolean };
};

/** The problems of a server, a box each, most pressing first. */
function problems(
  host: Host,
  actions: {
    onLogIn: () => void;
    onInstall: () => void;
    onTryAgain: () => void;
    onTakeOver: () => void;
    onPairAgain: () => void;
    onReconnect: () => void;
    trying: boolean;
    tried: boolean;
  },
): Problem[] {
  const list: Problem[] = [];
  const { link } = host;
  const why = link.message ? `: ${sentence(sshReason(link.message))}` : ".";
  if (needsLogin(host)) {
    list.push({
      tone: "warn",
      text: `Pinrail needs you to log in to this server${why}`,
      ssh: link.message,
      action: { label: "Log in", name: `Log in to ${host.name}`, onClick: actions.onLogIn },
    });
  } else if (link.state === "unreachable") {
    list.push({
      tone: "danger",
      text: `Pinrail ${actions.tried ? "still cannot" : "cannot"} reach this server${why}`,
      ssh: link.message,
      action: {
        label: actions.trying ? "Trying…" : "Try again",
        name: `Try ${host.name} again`,
        onClick: actions.onTryAgain,
        busy: actions.trying,
      },
    });
  }
  const dropped = reconnecting(host);
  if (dropped) list.push({ tone: "warn", text: dropped });
  if (link.connection?.state === "taken_over") {
    list.push({
      tone: "warn",
      text: "Pinrail on another computer is using this server. A server works with one computer at a time.",
      action: { label: "Take over", name: `Take over ${host.name}`, onClick: actions.onTakeOver },
    });
  }
  if (link.duplicate_of) {
    list.push({
      tone: "warn",
      text: `This server is already added as ${link.duplicate_of}. Pinrail connects to it there, and you can remove this one.`,
    });
  }
  const pairAgain = { label: "Pair again", name: `Pair again with ${host.name}`, onClick: actions.onPairAgain };
  if (host.kind === "direct" && link.connection?.state === "unpaired") {
    list.push({
      tone: "warn",
      text: (
        <>
          Another computer removed this computer from the devices paired with this server. To connect again, run this on{" "}
          {host.name}, choose Pair again and paste the link it prints:
          <ServerCommand command="pinrail-host pair-code" />
        </>
      ),
      action: pairAgain,
    });
  } else if (host.kind === "ssh" && host.unpaired) {
    list.push({
      tone: "warn",
      text: "Another computer removed this computer from the devices paired with this server. Pinrail connects to it over SSH only.",
      action: pairAgain,
    });
  }
  const incompatible = link.connection?.state === "incompatible";
  const tryAgain = { label: "Try again", name: `Connect to ${host.name} again`, onClick: actions.onReconnect };
  if (incompatible && link.connection?.newer === true) {
    list.push({
      tone: "warn",
      text: "This server has a newer Pinrail than this app. Update this app to connect to it.",
      action: tryAgain,
    });
  } else if (host.kind === "direct" && link.install === "upgrade" && link.upgrade_command) {
    list.push({
      tone: "warn",
      text: (
        <>
          This server has an older Pinrail than this app. Run this on {host.name} to upgrade it:
          <ServerCommand command={link.upgrade_command} />
        </>
      ),
      action: incompatible ? tryAgain : undefined,
    });
  }
  if (link.state !== "logged_in") return list;
  const probe = link.probe;
  if (link.probe_error) list.push({ tone: "danger", text: link.probe_error });
  else if (probe && !probe.supported) {
    list.push({
      tone: "danger",
      text: `${probe.system} ${probe.arch} is not supported. Pinrail runs on Linux and macOS, on x86-64 and arm64.`,
    });
  }
  if (link.install === "needed") {
    list.push({
      tone: "warn",
      text: "Pinrail is not installed on this server. Install it to start agents there.",
      action: { label: "Install Pinrail", name: `Install Pinrail on ${host.name}`, onClick: actions.onInstall },
    });
  } else if (link.install === "upgrade") {
    list.push({
      tone: "warn",
      text: `This server has Pinrail ${probe?.host_version ?? "of an older version"}, and this app needs a newer one.`,
      action: { label: "Upgrade Pinrail", name: `Upgrade Pinrail on ${host.name}`, onClick: actions.onInstall },
    });
  }
  if (pathHint(host)) {
    list.push({
      tone: "warn",
      text: (
        <>
          Your login shell does not find <span className="mono">pinrail</span>. Add{" "}
          <span className="mono">export PATH="$HOME/.local/bin:$PATH"</span> to your shell profile, so that agents you
          start yourself can report to Pinrail.
        </>
      ),
    });
  }
  if (stopsAtLogout(host)) {
    list.push({
      tone: "warn",
      text: (
        <>
          Agents on {host.name} stop when you log out of it. Run{" "}
          <span className="mono">sudo loginctl enable-linger {probe!.user}</span> on {host.name} to keep them running.
        </>
      ),
    });
  }
  return list;
}

/** A host's row: its name and destination, its state, its menu, what the probe found, its problems and its agents. */
function HostRow({
  host,
  loggingIn,
  onLogIn,
  onLoginDone,
  onInstall,
  onUninstall,
  onTryAgain,
  onTakeOver,
  onPairAgain,
  onReconnect,
  onRename,
  onDirect,
  onRemove,
}: {
  host: Host;
  /** whether its login is open, in place of the problem it fixes */
  loggingIn: boolean;
  onLogIn: () => void;
  onLoginDone: (loggedIn?: Host) => void;
  onInstall: () => void;
  onUninstall: () => void;
  /** checks the server now, until it says what it found */
  onTryAgain: () => Promise<void>;
  /** connects to the server that another computer took over */
  onTakeOver: () => void;
  /** pairs this computer again with a server that no longer lists it */
  onPairAgain: () => void;
  /** connects again to a server that speaks another version of the protocol */
  onReconnect: () => void;
  onRename: () => void;
  onDirect: () => void;
  onRemove: () => void;
}) {
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [trying, setTrying] = useState(false);
  // whether the person tried since the server became unreachable
  const [tried, setTried] = useState(false);
  const unreachable = host.link.state === "unreachable";
  if (tried && !unreachable) setTried(false);
  const tryAgain = () => {
    setTrying(true);
    // a refused connection fails at once, too fast to see that it was tried
    const seen = new Promise((resolve) => setTimeout(resolve, TRYING_SHOWS_MS));
    void Promise.all([onTryAgain(), seen]).finally(() => {
      setTrying(false);
      setTried(true);
    });
  };
  const local = host.kind === "local";
  const state: ReturnType<typeof stateOf> =
    trying && unreachable ? { label: "Checking…", tone: "neutral" } : stateOf(host);
  const probe = host.link.probe;
  const linked = host.link.connection?.state === "ready";
  return (
    <div className="host-row" data-testid={`host-${host.id}`}>
      <span className="settings-row-icon">{local ? <Laptop size={15} /> : <Server size={15} />}</span>
      <div className="host-row-text">
        <div className="settings-label">{host.name}</div>
        <div className="settings-desc">
          {local ? (
            "Agents run here."
          ) : host.kind === "direct" ? (
            "Paired with a code"
          ) : (
            <span className="mono">{host.target}</span>
          )}
        </div>
      </div>
      <HostState {...state} />
      <div className="host-row-actions">
        {local ? null : (
          <button
            type="button"
            className="bar-button"
            aria-label={`Actions for ${host.name}`}
            aria-haspopup="menu"
            onClick={(event) => setMenu(event.currentTarget)}
          >
            <MoreHorizontal size={15} />
          </button>
        )}
      </div>
      {!local && host.link.state === "logged_in" && probe?.supported ? (
        <dl className="host-facts">
          <div>
            <dt>System</dt>
            <dd>
              {systemName(probe.system)} {probe.arch}
            </dd>
          </div>
          <div>
            <dt>Pinrail</dt>
            <dd>{probe.host_version ?? "Not installed"}</dd>
          </div>
          {linked ? null : (
            <div>
              <dt>Agents</dt>
              <dd>{probe.agents.length ? probe.agents.map((a) => a.label).join(", ") : "None found"}</dd>
            </div>
          )}
        </dl>
      ) : null}
      {loggingIn ? <HostLogin host={host} onDone={onLoginDone} /> : null}
      {local || loggingIn
        ? null
        : problems(host, {
            onLogIn,
            onInstall,
            onTryAgain: tryAgain,
            onTakeOver,
            onPairAgain,
            onReconnect,
            trying,
            tried,
          }).map((problem, i) => <HostProblem key={i} problem={problem} />)}
      {!local && linked && host.link.install !== "uninstalling" ? <HostAgents host={host} /> : null}
      {local ? null : <HostDevices host={host} linked={linked} />}
      {menu ? (
        <PopoverMenu
          anchor={menu}
          label={`Actions for ${host.name}`}
          entries={[
            { label: "Rename", icon: Pencil, onPick: onRename },
            // the server's host listens where the link tells it to
            ...(linked ? [{ label: "Direct connection", icon: Network, onPick: onDirect }] : []),
            // a server that needs an install or an upgrade has a button for it
            ...(host.link.state === "logged_in" && host.link.install === "current"
              ? [{ label: "Reinstall Pinrail", icon: RefreshCw, onPick: onInstall }]
              : []),
            // its agents are disconnected through the link to it
            ...(linked &&
            host.kind === "ssh" &&
            host.link.install !== "installing" &&
            host.link.install !== "uninstalling"
              ? [{ label: "Uninstall Pinrail", icon: PackageX, onPick: onUninstall, danger: true }]
              : []),
            { label: "Remove", icon: Trash2, onPick: onRemove, danger: true },
          ]}
          align="right"
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

/** A state as a coloured dot and its name, with a line under it. */
function HostState({ label, tone, detail }: { label: string; tone: Tone | "off"; detail?: string }) {
  return (
    <span className={`host-state is-${tone}`}>
      <i aria-hidden />
      <span>{label}</span>
      {detail ? <small>{detail}</small> : null}
    </span>
  );
}

/** A problem's box: what is wrong in a sentence, what ssh said behind
 *  Show the SSH error, and the button that fixes it. */
function HostProblem({ problem }: { problem: Problem }) {
  return (
    <div className={`host-problem is-${problem.tone}`}>
      <div className="host-problem-text">
        <p>{problem.text}</p>
        {problem.ssh ? (
          <details className="host-more">
            <summary>Show the SSH error</summary>
            <pre>{problem.ssh}</pre>
          </details>
        ) : null}
      </div>
      {problem.action ? (
        <button
          type="button"
          className="chrome-button button-primary"
          aria-label={problem.action.name}
          disabled={problem.action.busy}
          onClick={problem.action.onClick}
        >
          {problem.action.label}
        </button>
      ) : null}
    </div>
  );
}

/** What each state of an agent on a server is called. */
const AGENT_STATE: Record<HostAgent["state"], string> = {
  connected: "Connected",
  outdated: "Outdated",
  absent: "Not connected",
  theirs: "Has its own skill",
};

/** What each state of an agent means, under its name. */
const AGENT_NOTE: Partial<Record<HostAgent["state"], string>> = {
  absent: "Pinrail can start it, but it does not report its status.",
  outdated: "Its Pinrail skill and hooks are from an older version.",
  theirs: "It has a pinrail skill of your own, which Pinrail leaves alone.",
};

const AGENT_TONE: Record<HostAgent["state"], Tone | "off"> = {
  connected: "ok",
  outdated: "warn",
  absent: "off",
  theirs: "neutral",
};

/** The agents found on a connected server, folded into a line that counts
 *  them and names what needs the person, with the button for the first of
 *  those. Unfolded, each agent has its state and Connect, Update or
 *  Disconnect, as Settings › Agents shows those of this computer.
 *  Connecting writes the app's skill and the hooks that report the agent's
 *  status on the server. */
function HostAgents({ host }: { host: Host }) {
  const [agents, setAgents] = useState<HostAgent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the agent whose change is on its way
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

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

  if (agents === null) {
    return problem ? <p className="host-agents-line host-agents-error">{problem}</p> : null;
  }
  const found = agents.filter((a) => a.found);
  if (found.length === 0) return <p className="host-agents-line">No agents were found on this server.</p>;
  const needs = found.filter((a) => a.state === "absent" || a.state === "outdated");
  const first = needs[0];
  const count = `${found.length} ${found.length === 1 ? "agent" : "agents"}`;
  return (
    <div className="host-agents-fold">
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary data-testid="host-agents-line">
          <span className="host-agents-count">{count}</span>
          {found.every((a) => a.state === "connected") && found.length > 1 ? (
            <span>· all connected</span>
          ) : (
            found.map((a) => (
              <span key={a.id} className={needs.includes(a) ? "is-need" : undefined}>
                · {a.name} {AGENT_STATE[a.state].toLowerCase()}
              </span>
            ))
          )}
        </summary>
        <ul className="host-agents" aria-label={`Agents on ${host.name}`}>
          {found.map((agent) => (
            <li key={agent.id} className="host-agent" data-testid={`host-agent-${agent.id}`}>
              <div className="host-agent-text">
                <span className="host-agent-name">{agent.name}</span>
                {AGENT_NOTE[agent.state] ? <span className="host-agent-note">{AGENT_NOTE[agent.state]}</span> : null}
              </div>
              <HostState label={AGENT_STATE[agent.state]} tone={AGENT_TONE[agent.state]} />
              <div className="host-row-actions">
                {agent.state === "absent" || agent.state === "outdated" ? (
                  <button
                    type="button"
                    className="chrome-button button-primary"
                    aria-label={`${agent.state === "absent" ? "Connect" : "Update"} ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, true)}
                  >
                    {agent.state === "absent" ? "Connect" : "Update"}
                  </button>
                ) : null}
                {agent.state === "connected" || agent.state === "outdated" ? (
                  <button
                    type="button"
                    className="host-text-button"
                    aria-label={`Disconnect ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, false)}
                  >
                    Disconnect
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </details>
      {first && !open ? (
        <button
          type="button"
          className="chrome-button button-primary host-agents-action"
          disabled={busy !== null}
          onClick={() => void change(first, true)}
        >
          {first.state === "absent" ? "Connect" : "Update"} {first.name}
        </button>
      ) : null}
      {problem ? <p className="host-agents-error">{problem}</p> : null}
    </div>
  );
}

/** The devices paired with a server, folded into a line that names them,
 *  each with Remove. Nothing shows while this computer is the only one. */
function HostDevices({ host, linked }: { host: Host; linked: boolean }) {
  const [devices, setDevices] = useState<HostDevice[]>([]);
  const [removing, setRemoving] = useState<HostDevice | null>(null);

  // read again once the server connects, which then lists its devices,
  // and each time the list is opened
  const read = useCallback(() => {
    runtime.hostDevices(host.id).then(setDevices, () => {});
  }, [host.id]);
  useEffect(read, [read, linked]);

  if (devices.every((d) => d.this)) return null;
  return (
    <div className="host-agents-fold">
      <details
        onToggle={(e) => {
          if (e.currentTarget.open) read();
        }}
      >
        <summary data-testid="host-devices-line">
          <span className="host-agents-count">
            {devices.length} paired {devices.length === 1 ? "device" : "devices"}
          </span>
          {devices.map((d) => (
            <span key={d.key}>· {d.name}</span>
          ))}
        </summary>
        <ul className="host-agents" aria-label={`Devices paired with ${host.name}`}>
          {devices.map((device) => (
            <li key={device.key} className="host-agent">
              <div className="host-agent-text">
                <span className="host-agent-name">{device.name}</span>
                <span className="host-agent-note">
                  {device.removing
                    ? `Removed once Pinrail connects to ${host.name}.`
                    : `${device.this ? "This computer. " : ""}Paired on ${stamp(device.paired_at)}.`}
                </span>
              </div>
              <span />
              <div className="host-row-actions">
                {device.this || device.removing ? null : (
                  <button
                    type="button"
                    className="host-text-button"
                    aria-label={`Remove ${device.name}`}
                    onClick={() => setRemoving(device)}
                  >
                    Remove
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </details>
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
    </div>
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
          Remove {device.name} from {host.name}?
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
          Remove
        </button>
      </div>
    </Dialog>
  );
}

/** The port a server's host listens on unless the person sets another. */
const DIRECT_PORT = 47620;

/** Turns the direct connection of a server on or off, on the address the
 *  person picks from those found on the server, or types. */
function DirectConnectionDialog({ host, onClose }: { host: Host; onClose: () => void }) {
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
  // the command that unpairs this computer there, when the server could not be told
  const [unpair, setUnpair] = useState<string | null>(null);

  const remove = async () => {
    try {
      const removed = await runtime.removeHost(host.id);
      if (removed?.unpair_command) setUnpair(removed.unpair_command);
      else onRemoved();
    } catch (e) {
      setProblem(errorMessage(e));
    }
  };

  if (unpair) {
    return (
      <Dialog labelledBy="remove-host-title" className="host-dialog" onClose={onRemoved}>
        <div className="dialog-head">
          <h2 id="remove-host-title">{host.name} is removed</h2>
        </div>
        <p className="dim">
          Pinrail could not reach {host.name}, so it still lists this computer as a paired device. Run this on{" "}
          {host.name} to remove it:
          <ServerCommand command={unpair} />
        </p>
        <div className="dialog-actions">
          <button type="button" className="chrome-button button-primary" onClick={onRemoved}>
            Done
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog labelledBy="remove-host-title" className="host-dialog" initialFocus={cancel} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="remove-host-title">Remove {host.name}?</h2>
      </div>
      <p className="dim">
        Pinrail forgets this host. Sessions that ran on it stay in Pinrail, and you can add the host again later.
        {host.link.probe?.host_version ? (
          <>
            {" "}
            Pinrail stays installed on the server. To delete it there too, choose <b>Uninstall Pinrail</b> in the
            server's menu first.
          </>
        ) : null}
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

/** A terminal in the server's row that runs ssh, where the person answers
 *  what the server asks. It goes once the server is logged in. Cancelling
 *  it, or leaving the section, stops the login, so that no prompt is left
 *  waiting. */
function HostLogin({ host, onDone }: { host: Host; onDone: (loggedIn?: Host) => void }) {
  const [terminal, setTerminal] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const stopping = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { id } = host;

  useEffect(() => {
    // React's strict mode runs an effect twice, which is not leaving
    clearTimeout(stopping.current);
    runtime.loginHost(id).then(
      (opened) => setTerminal(opened.terminal),
      (e: unknown) => setProblem(errorMessage(e)),
    );
    return () => {
      stopping.current = setTimeout(() => {
        if (!finished.current) void runtime.stopLogin(id).catch(() => {});
      });
    };
  }, [id]);

  useEffect(() => {
    if (terminal) box.current?.scrollIntoView({ block: "nearest" });
  }, [terminal]);

  // the login ends when ssh exits; the server is then checked at once
  const done = useEffectEvent((now: Host) => {
    finished.current = true;
    onDone(now);
  });
  useEffect(() => {
    if (!terminal) return;
    const timer = setInterval(() => {
      void runtime.hosts().then(
        (hosts) => {
          const now = hosts.find((h) => h.id === id);
          if (now?.link.state === "logged_in" && !finished.current) done(now);
        },
        () => {},
      );
    }, 1_000);
    return () => clearInterval(timer);
  }, [terminal, id]);

  return (
    <div className="host-login" role="group" aria-label={`Log in to ${host.name}`} ref={box}>
      <div className="host-login-head">
        <p>
          Answer what <span className="mono">ssh</span> asks, such as a password or a two-factor code. Pinrail keeps the
          connection open, so you log in once.
        </p>
        <button type="button" className="chrome-button" onClick={() => onDone()}>
          Cancel
        </button>
      </div>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {terminal ? (
        <div className="host-login-terminal">
          <TerminalPane terminal={terminal} autoFocus takeControl hints={[]} />
        </div>
      ) : null}
    </div>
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

/** The dialog's verb, and what it says while it works, for what a server's
 *  install needs. */
const INSTALL_WORDS = {
  needed: ["Install", "Installing…"],
  upgrade: ["Upgrade", "Upgrading…"],
  current: ["Reinstall", "Reinstalling…"],
} as const;

/** Asks before Pinrail installs, reinstalls or upgrades its programs on a server, and
 *  says what it puts where. While it installs, it shows how far it got. */
function InstallDialog({ host, onDone }: { host: Host; onDone: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState<Host>(host);
  const [verb, doing] =
    INSTALL_WORDS[host.link.install === "upgrade" || host.link.install === "current" ? host.link.install : "needed"];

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
function UninstallDialog({ host, onDone }: { host: Host; onDone: () => void }) {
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
