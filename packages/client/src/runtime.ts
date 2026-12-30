// The core's agent runtime, as the window calls it: the runs Pinrail
// started, and tickets to attach to their terminals.

import { request, serverUrl } from "./client";
import type { SessionMessage } from "./types";

const seg = encodeURIComponent;

/** The session a run is in: by Pinrail's id, with the agent's own id,
 *  which is null until an agent that chooses it reports it. */
export type RunSession = {
  agent: string;
  id: string;
  agent_session: string | null;
  /** the name it is shown by, where a list gives it */
  name?: string;
};

/** A run, as the core describes it. */
export type Run = {
  id: string;
  host: string;
  /** the host's name in Settings › Hosts; a run just started has none */
  host_name?: string | null;
  agent: string;
  /** a new session, or one resumed */
  kind?: "start" | "resume";
  state: "starting" | "running" | "ended";
  /** `<host>:<terminal id>`, once the host has spawned the agent */
  terminal: string | null;
  folder: string;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
  exit_code: number | null;
  exit_signal: string | null;
  session: RunSession | null;
  /** the session of the agent that started it with `pinrail start`, with
   *  the name it is shown by; null when the person started it */
  parent?: { agent: string; id: string; name?: string | null } | null;
  /** the session of the agent that stopped it with `pinrail stop`; null
   *  when the person stopped it or it ended by itself */
  stopped_by?: { agent: string; id: string; name?: string | null } | null;
  /** what the person started it with; only a single run has them */
  task?: string | null;
  args?: string[];
};

/** The terminal host, as the app reads it for diagnosis. */
export type HostStatus = {
  id: string;
  link: { enabled: boolean; state: string };
  info?: { version: string; started_at: string; terminals: number };
};

/** A host agents run on, as Settings › Hosts lists it: this computer, a
 *  server the person added, reached with SSH at `target`, or a server
 *  paired with a code, reached only by direct connection. */
export type Host = {
  id: string;
  name: string;
  kind: "local" | "ssh" | "direct" | "relay";
  target: string | null;
  created_at: string;
  last_seen_at: string | null;
  /** whether the server no longer lists this computer as paired, as when
   *  another computer removed it */
  unpaired?: boolean;
  /** the name of the icon the person chose, or null for the system's */
  icon?: string | null;
  /** the system a server runs, once it is known: `linux`, `macos` or
   *  `windows` */
  system?: string | null;
  /** the link's state: `ready` for this computer once its host runs; for
   *  a server, `checking`, `logged_in`, `login_needed` or `unreachable`,
   *  with what ssh said and the seconds until the next try; `paired` for a
   *  server paired with a code */
  link: {
    enabled: boolean;
    state: string;
    message?: string;
    next_try_in?: number;
    /** with `login_needed`, whether only an SSH key or an SSH agent can log
     *  in, as on Windows, where `ssh` cannot keep a password's login */
    needs_key?: boolean;
    /** on this computer, while another one uses it: which, and whether it
     *  took the host from this one, as in `connection` for a server */
    by?: HostHolder;
    lost?: boolean;
    /** what the server had when it was last probed, or why the probe failed */
    probe?: HostProbe;
    probe_error?: string;
    /** the name of the host added before that is the same server, which
     *  Pinrail connects to in its place */
    duplicate_of?: string;
    /** whether Pinrail is to be installed or upgraded there */
    install?: "needed" | "upgrade" | "current" | "unsupported" | "installing" | "uninstalling";
    /** for a server paired with a code that needs an upgrade, the command
     *  to run on it */
    upgrade_command?: string;
    /** while installing, where the install is, with the bytes so far and in
     *  all while downloading or copying */
    progress?: {
      stage: "preparing" | "downloading" | "copying" | "checking" | "probing" | "uninstalling";
      done?: number;
      total?: number;
    };
    /** the link to the server's host, once Pinrail links to it */
    connection?: HostConnection;
  };
};

/** The state of the link to a server's host: while `reconnecting`, the
 *  seconds until the next try and why the last one failed; `incompatible`
 *  when the host there speaks another version of the protocol. */
export type HostConnection = {
  enabled: boolean;
  state: "connecting" | "ready" | "reconnecting" | "incompatible" | "taken_over" | "unpaired" | "offline";
  attempt?: number;
  next_in?: number;
  reason?: string;
  /** while `reconnecting`, whether the host closed the handshake of the last
   *  few tries, as it does once this computer is no longer paired */
  refused?: boolean;
  /** while `incompatible`, whether the host is the newer side, if it said */
  newer?: boolean | null;
  /** while `taken_over`, the computer that uses the host, as far as the host
   *  says: one of an earlier version leaves out what it does not know */
  by?: HostHolder;
  /** while `taken_over`, whether that computer took the host from this one */
  lost?: boolean;
  /** while `ready`, how the link reaches the server: directly or over SSH */
  route?: "direct" | "ssh";
  /** on the direct route, the address it connected to, and its network */
  address?: string;
  network?: HostNetwork;
};

/** A computer that uses a host: its name, since when, and how many agents
 *  run on the host. */
export type HostHolder = { name: string | null; since: string | null; agents: number | null };

/** The network of an address: Tailscale, a local network, or another. */
export type HostNetwork = "tailscale" | "lan" | "other";

/** The direct connection of a server: the addresses its host could listen
 *  on, and the addresses and port it listens on, or `null` while it is off. */
export type HostDirect = {
  addresses: { address: string; network: HostNetwork }[];
  direct: { addresses: string[]; port: number } | null;
};

/** A pairing by code under way: `waiting` for the person at the server to
 *  confirm the code, `paired` with the server added, `refused` when they
 *  did not, or `failed` with why. */
export type HostPairing =
  | { state: "waiting"; code: string }
  | { state: "paired"; host: Host }
  | { state: "refused" }
  | { state: "failed"; message: string };

/** A device paired with a server, which may connect to it directly. */
export type HostDevice = {
  /** its public key, in hex */
  key: string;
  name: string;
  paired_at: string;
  /** whether it is this computer */
  this: boolean;
  /** removed by the person, and not by the server yet, as while it is not connected */
  removing: boolean;
};

/** An agent on a server, found or not, with the state of its connection
 *  to Pinrail: `connected` with the app's skill as it is now, `outdated`
 *  with an older one, `absent` with none, and `theirs` with a `pinrail`
 *  skill of the person's own, which Connect leaves alone. */
export type HostAgent = {
  id: string;
  name: string;
  /** its configuration folder is on the server */
  found: boolean;
  /** where its skill goes */
  skill: string;
  state: "absent" | "connected" | "outdated" | "theirs";
};

/** A host an agent can start on, as the browser extension reads it. */
export type StartableHost = Pick<Host, "id" | "name" | "kind" | "icon" | "system"> & {
  /** whether it is connected */
  ready: boolean;
  /** the ids of the agents its last probe found */
  agents: string[];
};

/** What a server has, as a probe over SSH read it. */
export type HostProbe = {
  system: string;
  arch: string;
  /** whether Pinrail runs on this system and CPU */
  supported: boolean;
  user: string;
  home: string;
  /** the version of the pinrail-host Pinrail installed there */
  host_version: string | null;
  /** the pinrail the login shell finds, and its version */
  pinrail_path: string | null;
  pinrail_version: string | null;
  linger: boolean | null;
  tailscale: string[];
  agents: { id: string; label: string; path: string }[];
};

/** A `Host` entry of the person's SSH config, with `added` when a host
 *  already has it as its destination. */
export type SshConfigHost = {
  alias: string;
  hostname: string | null;
  user: string | null;
  port: number | null;
  added: boolean;
};

/** A message a session's agent sent another session, with the session it
 *  went to. */
export type SentMessage = { to: { agent: string; id: string; name: string }; message: SessionMessage };

/** What a session's agent did with other sessions: the runs it started,
 *  latest first, and the messages it sent, oldest first. */
export type Delegated = { runs: Run[]; sent: SentMessage[] };

/** An agent Pinrail can start, as the host finds it. */
export type StartableAgent = {
  id: string;
  name: string;
  program: string;
  installed: boolean;
  version: string | null;
  /** Whether this is the installed agent with the most sessions in the
   *  last 30 days, which Pinrail picks for a new session */
  preferred: boolean;
  /** Whether Pinrail chooses the session's id; one that chooses its own
   *  tells Pinrail only through its hooks */
  names_session?: boolean;
  /** Whether its hooks report its status on this computer; null for an
   *  agent whose hooks Pinrail does not install */
  reports?: boolean | null;
  /** What connecting it installs for its status: hooks, or an extension; null for
   *  an agent it installs nothing for */
  installs?: "hooks" | "extension" | "plugin" | null;
};

/** One limit of an agent's subscription. */
export type UsageLimit = {
  id: string;
  /** its period, such as `5-hour` or `Weekly` */
  label: string;
  /** the models it is for, when it is not for all of them */
  scope: string | null;
  window_minutes: number | null;
  /** from 0 to 100 */
  used_percent: number;
  resets_at: string | null;
};

/** How much of its subscription's limits an agent has used: the same
 *  record for every agent. */
export type AgentUsage = {
  agent: string;
  name: string;
  /** `failed` with limits has those last read, at `checked_at` */
  status: "ok" | "signed_out" | "failed";
  plan: string | null;
  checked_at: string;
  limits: UsageLimit[];
  /** a line for the person, such as how to sign in, with commands in
   *  backticks */
  message: string | null;
};

/** A terminal of the person's own: a shell with no agent. */
export type Shell = {
  /** `<host>:<terminal id>` */
  terminal: string;
  host: string;
  /** the folder it started in, and the repository it was opened for */
  folder: string;
  repo: string | null;
  started_at: string;
  /** the program in its foreground, with the folder it is in, which is the
   *  shell itself while it waits for a command; null when its host cannot
   *  say */
  program: { pid?: number; name?: string | null; args?: string[]; cwd?: string | null } | null;
  /** whether a program other than the shell runs in it */
  busy: boolean;
};

/** A folder on a server, as the New session page browses it. */
export type HostFolders = { path: string; parent: string | null; folders: string[] };

/** A folder agents worked in lately. */
export type RecentFolder = {
  folder: string;
  repo: string | null;
  branch: string | null;
  exists: boolean;
  used_at: string;
  /** the agent whose own history names the folder, by its id, for one
   *  Pinrail has not seen itself */
  agent?: string | null;
};

export type StartRequest = {
  agent: string;
  /** The folder it works in; none for a chat */
  folder?: string;
  /** Start in a folder Pinrail makes, with no repository */
  chat?: boolean;
  /** The host to start on, a server's id; this computer when left out */
  host?: string;
  task?: string;
  args?: string[];
  /** A work item, by its key, that the new session claims */
  item?: string;
  /** Files attached before the start, by the names they were staged
   *  under, which the agent reads with the task */
  files?: { draft: string; names: string[] };
  /** The browser tab the person shares with the new session, which the
   *  first task's note names */
  browser_tab?: { tab: number; url: string; title: string; browser?: string };
  cols: number;
  rows: number;
  local_id: string;
};

export const runtime = {
  /** The agents Pinrail can start: as the core last found them, at once,
   *  or, with `fresh`, once it has looked again, so that one installed
   *  since shows. */
  startable: async (fresh = false) =>
    (await request<{ agents: StartableAgent[] }>("GET", `/api/v1/agents/startable${fresh ? "?fresh=true" : ""}`))
      .agents,
  /** The limits of the agents' subscriptions, as the core last read them,
   *  or, with `fresh`, read again now. */
  usage: (fresh = false) =>
    request<{ agents: AgentUsage[]; checked_at: string }>(
      "GET",
      `/api/v1/agents/usage${fresh ? "?fresh=true" : ""}`,
      undefined,
      { asPerson: true },
    ),
  /** The folders agents worked in lately, on this computer or on the
   *  server `host`. */
  recentFolders: async (host?: string) =>
    (
      await request<{ folders: RecentFolder[] }>(
        "GET",
        `/api/v1/folders/recent${host ? `?host=${encodeURIComponent(host)}` : ""}`,
        undefined,
        { asPerson: true },
      )
    ).folders,
  /** A folder on a server, the home folder unless `path` names one, with
   *  its parent and its subfolders by name. */
  hostFolders: (id: string, path = "") =>
    request<HostFolders>("GET", `/api/v1/hosts/${seg(id)}/folders?path=${encodeURIComponent(path)}`, undefined, {
      asPerson: true,
    }),
  start: (body: StartRequest) =>
    // why the new session could not claim the item it was started on
    request<{ run: Run; session: RunSession; claim_refused?: string }>("POST", "/api/v1/runs", {
      host: "local",
      ...body,
    }),
  status: () => request<{ enabled: boolean; state?: string }>("GET", "/api/v1/runtime"),
  /** The local terminal host: what it says of itself, while the app is
   *  linked to it. */
  host: () => request<HostStatus>("GET", "/api/v1/hosts/local", undefined, { asPerson: true }),
  /** The hosts an agent can start on, this computer first, for a browser
   *  extension that may start agents. */
  startableHosts: async () =>
    (await request<{ hosts: StartableHost[] }>("GET", "/api/v1/hosts/startable", undefined, { asPerson: true })).hosts,
  hosts: async () => (await request<{ hosts: Host[] }>("GET", "/api/v1/hosts", undefined, { asPerson: true })).hosts,
  sshConfigHosts: async () =>
    (await request<{ hosts: SshConfigHost[] }>("GET", "/api/v1/hosts/ssh-config", undefined, { asPerson: true })).hosts,
  /** Checks an SSH destination before it is added: whether `ssh` reaches
   *  it and logs in without prompting, with what `ssh` said when not. */
  tryHost: (target: string) =>
    request<{ state: "logged_in" | "login_needed" | "unreachable"; message?: string }>("POST", "/api/v1/hosts/try", {
      target,
    }),
  addHost: (target: string, name?: string) => request<Host>("POST", "/api/v1/hosts", { target, name }),
  /** Pairs with a server from the link `pinrail-host pair-code` printed
   *  there, and answers with the code to compare with the server's. */
  startHostPairing: (link: string, name?: string) =>
    request<{ id: string; code: string; address: string }>("POST", "/api/v1/hosts/pairings", { link, name }),
  /** A pairing by code, waiting up to 25 seconds for it to end. */
  hostPairing: (id: string) =>
    request<HostPairing>("GET", `/api/v1/hosts/pairings/${seg(id)}?wait=true`, undefined, { asPerson: true }),
  /** Stops a pairing by code that waits. */
  cancelHostPairing: (id: string) => request<void>("DELETE", `/api/v1/hosts/pairings/${seg(id)}`),
  renameHost: (id: string, name: string) => request<Host>("PATCH", `/api/v1/hosts/${seg(id)}`, { name }),
  /** Gives a host an icon, or with null the one of its system. */
  setHostIcon: (id: string, icon: string | null) => request<Host>("PATCH", `/api/v1/hosts/${seg(id)}`, { icon }),
  /** Removes a host. A server that could not be told to forget this
   *  computer gives the `unpair_command` to run there. */
  removeHost: (id: string) => request<{ unpair_command: string } | undefined>("DELETE", `/api/v1/hosts/${seg(id)}`),
  checkHost: (id: string) => request<Host>("POST", `/api/v1/hosts/${seg(id)}/check`),
  /** Connects to a server that another computer took over. */
  takeOverHost: (id: string) => request<Host>("POST", `/api/v1/hosts/${seg(id)}/take-over`),
  /** Pairs this computer again with a server reached with SSH that another
   *  computer removed it from. */
  pairHostAgain: (id: string) => request<Host>("POST", `/api/v1/hosts/${seg(id)}/pair-again`),
  /** Tries a server that speaks another version of the protocol again. */
  reconnectHost: (id: string) => request<Host>("POST", `/api/v1/hosts/${seg(id)}/reconnect`),
  loginHost: (id: string) => request<{ terminal: string }>("POST", `/api/v1/hosts/${seg(id)}/login`),
  stopLogin: (id: string) => request<void>("DELETE", `/api/v1/hosts/${seg(id)}/login`),
  /** Installs or upgrades pinrail-host and pinrail on a server; `linked`
   *  says whether ~/.local/bin/pinrail is Pinrail's. */
  installHost: (id: string) => request<Host & { linked: boolean }>("POST", `/api/v1/hosts/${seg(id)}/install`),
  /** Disconnects a server's agents, stops what runs there and deletes
   *  Pinrail from it. The server stays in the list. */
  uninstallHost: (id: string) => request<Host>("DELETE", `/api/v1/hosts/${seg(id)}/install`),
  /** The agents on a server, while the core is connected to it. */
  hostAgents: async (id: string) =>
    (await request<{ agents: HostAgent[] }>("GET", `/api/v1/hosts/${seg(id)}/agents`, undefined, { asPerson: true }))
      .agents,
  /** Writes the app's skill and the agent's hooks on a server, and answers
   *  with the server's agents. */
  connectHostAgent: async (id: string, agent: string) =>
    (await request<{ agents: HostAgent[] }>("PUT", `/api/v1/hosts/${seg(id)}/agents/${seg(agent)}`)).agents,
  /** Removes what connecting the agent wrote on a server. */
  disconnectHostAgent: async (id: string, agent: string) =>
    (await request<{ agents: HostAgent[] }>("DELETE", `/api/v1/hosts/${seg(id)}/agents/${seg(agent)}`)).agents,
  /** The devices paired with a server: as it last listed them while the
   *  core is not connected to it. */
  hostDevices: async (id: string) =>
    (await request<{ devices: HostDevice[] }>("GET", `/api/v1/hosts/${seg(id)}/devices`, undefined, { asPerson: true }))
      .devices,
  /** Removes a paired device from a server, and answers with the devices. */
  removeHostDevice: async (id: string, key: string) =>
    (await request<{ devices: HostDevice[] }>("DELETE", `/api/v1/hosts/${seg(id)}/devices/${seg(key)}`)).devices,
  /** The direct connection of a connected server. */
  hostDirect: (id: string) =>
    request<HostDirect>("GET", `/api/v1/hosts/${seg(id)}/direct`, undefined, { asPerson: true }),
  /** Turns on the direct connection of a connected server, or changes its
   *  address or port; the server then connects again. */
  setHostDirect: (id: string, addresses: string[], port?: number) =>
    request<HostDirect>("PUT", `/api/v1/hosts/${seg(id)}/direct`, { addresses, port }),
  /** Turns off the direct connection of a connected server. */
  stopHostDirect: (id: string) => request<HostDirect>("DELETE", `/api/v1/hosts/${seg(id)}/direct`),
  run: (id: string) => request<Run>("GET", `/api/v1/runs/${seg(id)}`),
  runs: (filter: { state?: "live" | "ended"; session?: string } = {}) => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
    const s = q.toString();
    return request<{ runs: Run[] }>("GET", `/api/v1/runs${s ? `?${s}` : ""}`);
  },
  /** The last lines a run's terminal showed. */
  output: async (id: string, lines = 20) =>
    (
      await request<{ text: string }>("GET", `/api/v1/runs/${seg(id)}/output?lines=${lines}`, undefined, {
        asPerson: true,
      })
    ).text,
  /** A run's screen as a paint any emulator reads, with its size: for an
   *  ended run, the screen it ended with. */
  screen: (id: string) =>
    request<{ paint: string; cols: number; rows: number }>("GET", `/api/v1/runs/${seg(id)}/screen`, undefined, {
      asPerson: true,
    }),
  /** Resumes a stopped session in a new terminal of `cols` by `rows`. */
  /** With `anyway`, also a session still running in another terminal, for
   *  an agent that allows it; in `folder` when its own is gone, which then
   *  becomes the session's folder. */
  resume: (
    session: { agent: string; id: string },
    body: { cols: number; rows: number; local_id: string; anyway?: boolean; folder?: string },
  ) =>
    request<{ run: Run; session: RunSession | null }>(
      "POST",
      `/api/v1/sessions/${seg(session.agent)}/${seg(session.id)}/resume`,
      { host: "local", ...body },
    ),
  /** The runs a restart of the computer stopped, with their sessions'
   *  titles, until they are resumed or dismissed. */
  restarted: async () =>
    (await request<{ runs: (Run & { title: string | null })[] }>("GET", "/api/v1/runtime/restarted")).runs,
  dismissRestart: () => request<void>("DELETE", "/api/v1/runtime/restarted"),
  delegated: (agent: string, id: string) =>
    request<Delegated>("GET", `/api/v1/sessions/${seg(agent)}/${seg(id)}/delegated`),
  stop: (id: string, force = false) => request<void>("POST", `/api/v1/runs/${seg(id)}/stop`, { force }),
  /** The person's own terminals on every connected host, oldest first. */
  shells: async () =>
    (await request<{ shells: Shell[] }>("GET", "/api/v1/shells", undefined, { asPerson: true })).shells,
  /** Opens a terminal, in the home folder unless `folder` names one. */
  openShell: (body: { host?: string; folder?: string; repo?: string; cols: number; rows: number }) =>
    request<Shell>("POST", "/api/v1/shells", body),
  /** Closes a terminal, with the programs in it. */
  closeShell: (terminal: string) => request<void>("DELETE", `/api/v1/shells/${seg(terminal)}`),
  /** A ticket that opens one attach to `terminal` within 30 seconds. */
  ticket: async (terminal: string) =>
    (await request<{ ticket: string }>("POST", `/api/v1/terminals/${seg(terminal)}/tickets`)).ticket,
  /** The WebSocket address of a terminal's attach, without its query. */
  attachUrl: async (terminal: string) =>
    `${(await serverUrl()).replace(/^http/, "ws")}/api/v1/terminals/${seg(terminal)}/attach`,
};

/** The agent to pick for a new session: the preferred one, else the first
 *  installed. */
export const defaultAgent = (agents: StartableAgent[]): StartableAgent | undefined =>
  agents.find((a) => a.preferred && a.installed) ?? agents.find((a) => a.installed);

/** The id of this computer among the hosts. */
export const LOCAL = "local";

/** The agents as a server has them: installed when it or its probe over
 *  SSH, `probed`, found them, and reporting when they are connected there. A
 *  server paired with a code has no probe. */
export function onServer(
  agents: StartableAgent[],
  probed: { id: string }[],
  there: HostAgent[] | null,
): StartableAgent[] {
  return agents.map((agent) => {
    const its = there?.find((a) => a.id === agent.id);
    const state = its?.state;
    return {
      ...agent,
      installed: !!its?.found || probed.some((a) => a.id === agent.id),
      version: null,
      preferred: false,
      // an agent Pinrail installs nothing for keeps its null
      reports:
        agent.reports === null || state === undefined
          ? (agent.reports ?? null)
          : state === "theirs"
            ? null
            : state !== "absent",
    };
  });
}

/** Whether an agent must be connected before it starts: one that chooses its
 *  own session's id tells Pinrail only through its hooks, and without them
 *  its session would never show. */
export const mustConnect = (agent: StartableAgent) => agent.names_session === false && agent.reports === false;
