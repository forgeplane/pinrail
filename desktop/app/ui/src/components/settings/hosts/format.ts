import type { Host, HostHolder, HostNetwork } from "../../../api/runtime";
import { timeOrStamp } from "../../../lib/format";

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

export type Tone = "ok" | "warn" | "danger" | "neutral";

/** What a host's state is called. */
export type StateLabel =
  | "Ready"
  | "Starting"
  | "In use"
  | "Installing Pinrail"
  | "Uninstalling Pinrail"
  | "Already added"
  | "Connected"
  | "Connecting…"
  | "Reconnecting"
  | "Upgrade needed"
  | "No longer paired"
  | "Not supported"
  | "Pinrail not installed"
  | "Log in needed"
  | "SSH key needed"
  | "Unreachable"
  | "Checking…";

/** Who uses a host that another computer uses, and whether it took the host
 *  from this one; null for any other host. */
export function holderOf(host: Host): { by: HostHolder; lost: boolean } | null {
  // this computer's own link is in the host itself
  const link = host.kind === "local" ? host.link : host.link.connection;
  if (link?.state !== "taken_over") return null;
  return { by: link.by ?? { name: null, since: null, agents: null }, lost: !!link.lost };
}

const inUse = (host: Host): { label: StateLabel; tone: Tone; detail?: string } => {
  const name = holderOf(host)?.by.name;
  return { label: "In use", tone: "warn", detail: name ? `by ${name}` : undefined };
};

/** A host's name in the middle of a sentence. */
export const hostInText = (host: Host) => (host.kind === "local" ? "this computer" : host.name);

/** Who uses the host and since when, as a sentence. */
export function holderLine(host: Host): string {
  const { by, lost } = holderOf(host) ?? { by: { name: null, since: null }, lost: false };
  const name = by.name ?? "Another computer";
  if (lost) return `${name} took over ${hostInText(host)}${by.since ? ` at ${timeOrStamp(by.since)}` : ""}.`;
  return by.since
    ? `${name} has been using ${hostInText(host)} since ${timeOrStamp(by.since)}.`
    : `${name} is using ${hostInText(host)}.`;
}

/** A host's state, with how a connected server is reached after it, as in
 *  "Connected over SSH". */
export function stateOf(host: Host): { label: StateLabel; tone: Tone; detail?: string } {
  if (host.kind === "local") {
    if (host.link.state === "taken_over") return inUse(host);
    return host.link.state === "ready" ? { label: "Ready", tone: "ok" } : { label: "Starting", tone: "neutral" };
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
      return { label: "Reconnecting", tone: "warn" };
    case "incompatible":
      return { label: "Upgrade needed", tone: "warn" };
    case "taken_over":
      return inUse(host);
    case "unpaired":
      return { label: "No longer paired", tone: "warn" };
  }
  switch (host.link.state) {
    case "paired":
      return { label: "Connecting…", tone: "neutral" };
    case "logged_in":
      return loggedIn(host);
    case "login_needed":
      return { label: host.link.needs_key ? "SSH key needed" : "Log in needed", tone: "warn" };
    case "unreachable":
      return { label: "Unreachable", tone: "danger" };
    default:
      return { label: "Checking…", tone: "neutral" };
  }
}

/** Each state of a server as a sentence about it, or null where agents
 *  can start there. */
const STATE_LINES: Record<StateLabel, (name: string) => string | null> = {
  Ready: () => null,
  Connected: () => null,
  Starting: (name) => `${name} is starting`,
  "In use": (name) => `${name} is in use by another computer`,
  "Installing Pinrail": (name) => `Pinrail is being installed on ${name}`,
  "Uninstalling Pinrail": (name) => `Pinrail is being uninstalled from ${name}`,
  "Already added": (name) => `${name} is added twice`,
  "Connecting…": (name) => `Connecting to ${name}…`,
  Reconnecting: (name) => `Reconnecting to ${name}`,
  "Upgrade needed": (name) => `Pinrail on ${name} needs an upgrade`,
  "No longer paired": (name) => `${name} is no longer paired with this computer`,
  "Not supported": (name) => `Pinrail does not support ${name}`,
  "Pinrail not installed": (name) => `Pinrail is not installed on ${name}`,
  "Log in needed": (name) => `Log in to ${name}`,
  "SSH key needed": (name) => `${name} needs an SSH key`,
  Unreachable: (name) => `${name} cannot be reached`,
  "Checking…": (name) => `Checking ${name}…`,
};

/** A server's state as a sentence about it, such as "box cannot be reached". */
export const stateSentence = (host: Host) => STATE_LINES[stateOf(host).label](host.name) ?? host.name;

/** A host's state as one sentence, for the session header, New session and
 *  the terminal menus: null where agents can start. */
export function stateLine(host: Host): string | null {
  const line = STATE_LINES[stateOf(host).label](host.name);
  const connection = host.link.connection;
  const holder = holderOf(host)?.by.name;
  if (holder) return `${host.name} is in use by ${holder}`;
  if (line && connection?.state === "reconnecting" && connection.next_in !== undefined) {
    return `${line}, next try in ${Math.max(1, Math.round(connection.next_in))} s`;
  }
  return line;
}

/** A server Pinrail logged in to over SSH, by what it needs before agents
 *  can start there. Green is kept for a server where they can. */
function loggedIn(host: Host): { label: StateLabel; tone: Tone } {
  const link = host.link;
  if (link.probe && !link.probe.supported) return { label: "Not supported", tone: "danger" };
  if (link.install === "needed") return { label: "Pinrail not installed", tone: "warn" };
  if (link.install === "upgrade") return { label: "Upgrade needed", tone: "warn" };
  if (link.install === "current") return { label: "Connecting…", tone: "neutral" };
  return { label: "Checking…", tone: "neutral" };
}

/** How a connected server is reached, after "Connected". */
function routeOf(connection: NonNullable<Host["link"]["connection"]>): string | undefined {
  if (connection.route === "ssh") return "over SSH";
  if (connection.route !== "direct") return undefined;
  return connection.network === "tailscale" ? "directly over Tailscale" : "directly";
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
export const NETWORK_NAMES: Record<HostNetwork, string> = {
  tailscale: "Tailscale",
  lan: "Local network",
  other: "Public address",
};

/** Why the link to the server's host is down, while it reconnects. */
export function reconnecting(host: Host): string | null {
  const connection = host.link.connection;
  if (connection?.state !== "reconnecting") return null;
  const reason = connection.reason ?? "";
  return reason ? `The connection to the server dropped: ${sentence(reason)}` : "The connection to the server dropped.";
}

/** Whether the server needs the person to log in, in a terminal. */
export const needsLogin = (host: Host) => host.link.state === "login_needed" && !host.link.needs_key;

/** What ssh said, ending as a sentence ends. */
export const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The end of what ssh said, after its last colon, as the reason in a
 *  sentence: "connection refused" from `ssh: connect to host pi port 22:
 *  Connection refused`. */
export function sshReason(message: string): string {
  const line = message.trim().split("\n")[0];
  const reason = line
    .slice(line.lastIndexOf(": ") + 1)
    .trim()
    .replace(/[.!?]$/, "");
  return /^[A-Z][a-z]/.test(reason) ? reason.charAt(0).toLowerCase() + reason.slice(1) : reason;
}

/** Whether Pinrail is installed but the login shell, or the PATH of a
 *  Windows server, finds another pinrail or none; agents started outside
 *  Pinrail need it for their hooks. */
export function pathHint(host: Host): boolean {
  const probe = host.link.probe;
  if (!probe?.host_version) return false;
  if (!probe.pinrail_path) return true;
  if (onWindows(host)) {
    // Windows ignores the case of a path
    const path = probe.pinrail_path.toLowerCase();
    return (
      path !== `${probe.home}\\.local\\bin\\pinrail.exe`.toLowerCase() &&
      !path.endsWith("\\dev.pinrail.desktop\\bin\\pinrail.exe")
    );
  }
  const ours = [`${probe.home}/.local/bin/pinrail`, `${probe.home}/.local/share/pinrail/bin/pinrail`];
  return !ours.includes(probe.pinrail_path);
}

/** Whether the server runs Windows, as its probe over SSH says or, on one
 *  paired with a code, its Pinrail. */
export const onWindows = (host: Host) => host.system === "windows" || host.link.probe?.system === "Windows";

/** What installs Pinrail on a server to pair with a code, run there: in
 *  PowerShell on Windows. */
export const serverInstallCommand = (windows: boolean) =>
  windows
    ? "& ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server"
    : "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server";

/** What prints a pairing link on a server, run there. The Windows install
 *  does not put pinrail-host on the PATH. */
export const pairCodeCommand = (windows: boolean) =>
  windows ? '& "$env:LOCALAPPDATA\\dev.pinrail.desktop\\bin\\pinrail-host.exe" pair-code' : "pinrail-host pair-code";

/** Whether the server stops its agents when the person logs out of it:
 *  lingering is off, and Pinrail could not turn it on. */
export const stopsAtLogout = (host: Host) => host.link.probe?.linger === false && !!host.link.probe.host_version;

/** A system's usual name: macOS for Darwin. */
export const systemName = (system: string) => (system === "Darwin" ? "macOS" : system);

/** An install started from Settings: what it does, whether it still runs,
 *  and why it failed, if it did. */
export type Install = { kind: "needed" | "upgrade" | "current"; busy: boolean; problem: string | null };

/** What an install under way is called. One that was not started here is
 *  only known to install. */
export const installing = (install: Install | undefined) =>
  install?.kind === "upgrade" ? "Upgrading" : install?.kind === "current" ? "Reinstalling" : "Installing";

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
