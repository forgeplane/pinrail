import { Laptop, MoreHorizontal, Network, PackageX, Pencil, RefreshCw, Server, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import { PopoverMenu } from "../../PopoverMenu";
import { HostAgents } from "./HostAgents";
import { HostDevices } from "./HostDevices";
import { HostLogin } from "./HostLogin";
import { ServerCommand } from "./ServerCommand";
import {
  stateOf,
  reconnecting,
  needsLogin,
  sentence,
  sshReason,
  pathHint,
  stopsAtLogout,
  systemName,
  type Tone,
} from "./format";

/** How long Try again shows that it checks, at least. */
const TRYING_SHOWS_MS = 800;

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
  const pairAgain = { label: "Pair again", name: `Pair again with ${host.name}`, onClick: actions.onPairAgain };
  const refused = host.kind === "direct" && link.connection?.state === "reconnecting" && link.connection.refused;
  const dropped = reconnecting(host);
  if (refused) {
    list.push({
      tone: "warn",
      text: (
        <>
          The server keeps refusing this computer, as it does when another computer removed it from the devices paired
          with the server. To pair again, run this on {host.name}, choose Pair again and paste the link it prints:
          <ServerCommand command="pinrail-host pair-code" />
        </>
      ),
      action: pairAgain,
    });
  } else if (dropped) list.push({ tone: "warn", text: dropped });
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
export function HostRow({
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
      {local && host.link.state === "taken_over" ? (
        <HostProblem
          problem={{
            tone: "warn",
            text: "Pinrail on another computer is using this computer as a server. A host works with one computer at a time.",
            action: { label: "Take over", name: `Take over ${host.name}`, onClick: onTakeOver },
          }}
        />
      ) : null}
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
export function HostState({ label, tone, detail }: { label: string; tone: Tone | "off"; detail?: string }) {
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
