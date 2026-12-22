import { useState, type ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import { agentsInNeed, type HostAgentsState } from "./HostAgents";
import { ServerCommand } from "./ServerCommand";
import { reconnecting, needsLogin, sentence, sshReason, pathHint, stopsAtLogout } from "./format";

/** What a host's row and its page can do to it; the section carries it out. */
export type HostActions = {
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
  /** reads the hosts again, after a change on the server's page */
  onChanged: () => void;
  onRemove: () => void;
};

/** How long Try again shows that it checks, at least. */
const TRYING_SHOWS_MS = 800;

/** A problem of a server and the button that fixes it, if one does. */
/** The steps that make a server ready, in order: Pinrail reaches it, logs
 *  in to it or is paired with it, runs on it, and finds its agents. */
export type Step = "reach" | "login" | "pinrail" | "agents";

export type Problem = {
  tone: "warn" | "danger";
  /** the step it belongs to, on the server's page */
  step: Step;
  /** a problem that does not stop agents from starting, such as a hint */
  warning?: boolean;
  text: ReactNode;
  /** what ssh said in full, behind Show the SSH error */
  ssh?: string;
  action?: { label: string; name: string; onClick: () => void; busy?: boolean; primary?: boolean };
};

/** The problems of a server, most pressing first: what stops agents from
 *  starting there, then what can lose work, then an agent that needs the
 *  person. The row shows the first, and the others on request. */
export function problems(
  host: Host,
  actions: Omit<HostActions, "onTryAgain"> & { onTryAgain: () => void; trying: boolean; tried: boolean },
  agents: HostAgentsState,
  /** the page shows every problem, the row leaves out the PATH hint */
  page = false,
): Problem[] {
  const list: Problem[] = [];
  const { link } = host;
  const why = link.message ? `: ${sentence(sshReason(link.message))}` : ".";
  if (needsLogin(host)) {
    list.push({
      tone: "warn",
      step: "login",
      text: `Pinrail needs you to log in to this server${why}`,
      ssh: link.message,
      action: { label: "Log in", name: `Log in to ${host.name}`, onClick: actions.onLogIn, primary: true },
    });
  } else if (link.state === "unreachable") {
    list.push({
      tone: "danger",
      step: "reach",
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
  const pairAgain = {
    label: "Pair again",
    name: `Pair again with ${host.name}`,
    onClick: actions.onPairAgain,
    primary: true,
  };
  const refused = host.kind === "direct" && link.connection?.state === "reconnecting" && link.connection.refused;
  const dropped = reconnecting(host);
  if (refused) {
    list.push({
      tone: "warn",
      step: "login",
      text: (
        <>
          The server keeps refusing this computer, as it does when another computer removed it from the devices paired
          with the server. To pair again, run this on {host.name}, choose Pair again and paste the link it prints:
          <ServerCommand command="pinrail-host pair-code" />
        </>
      ),
      action: pairAgain,
    });
  } else if (dropped) list.push({ tone: "warn", step: "reach", text: dropped });
  if (link.connection?.state === "taken_over") {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: "Pinrail on another computer is using this server. A server works with one computer at a time.",
      action: { label: "Take over", name: `Take over ${host.name}`, onClick: actions.onTakeOver },
    });
  }
  if (link.duplicate_of) {
    list.push({
      tone: "warn",
      step: "reach",
      text: `This server is already added as ${link.duplicate_of}. Pinrail connects to it there, and you can remove this one.`,
    });
  }
  if (host.kind === "direct" && link.connection?.state === "unpaired") {
    list.push({
      tone: "warn",
      step: "login",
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
      step: "reach",
      warning: true,
      text: "Another computer removed this computer from the devices paired with this server. Pinrail connects to it over SSH only.",
      action: pairAgain,
    });
  }
  const incompatible = link.connection?.state === "incompatible";
  const tryAgain = { label: "Try again", name: `Connect to ${host.name} again`, onClick: actions.onReconnect };
  if (incompatible && link.connection?.newer === true) {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: "This server has a newer Pinrail than this app. Update this app to connect to it.",
      action: tryAgain,
    });
  } else if (host.kind === "direct" && link.install === "upgrade" && link.upgrade_command) {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: (
        <>
          This server has an older Pinrail than this app. Run this on {host.name} to upgrade it:
          <ServerCommand command={link.upgrade_command} />
        </>
      ),
      action: incompatible ? tryAgain : undefined,
    });
  }
  if (link.state !== "logged_in") return [...list, ...agentProblems(host, agents)];
  const probe = link.probe;
  if (link.probe_error) list.push({ tone: "danger", step: "pinrail", text: link.probe_error });
  else if (probe && !probe.supported) {
    list.push({
      tone: "danger",
      step: "pinrail",
      text: `${probe.system} ${probe.arch} is not supported. Pinrail runs on Linux and macOS, on x86-64 and arm64.`,
    });
  }
  if (link.install === "needed") {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: "Pinrail is not installed on this server. Install it to start agents there.",
      action: {
        label: "Install Pinrail",
        name: `Install Pinrail on ${host.name}`,
        onClick: actions.onInstall,
        primary: true,
      },
    });
  } else if (link.install === "upgrade") {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: `This server has Pinrail ${probe?.host_version ?? "of an older version"}, and this app needs a newer one.`,
      action: {
        label: "Upgrade Pinrail",
        name: `Upgrade Pinrail on ${host.name}`,
        onClick: actions.onInstall,
        primary: true,
      },
    });
  }
  if (page && pathHint(host)) {
    list.push({
      tone: "warn",
      step: "agents",
      warning: true,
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
      step: "pinrail",
      warning: true,
      text: (
        <>
          Agents on {host.name} stop when you log out of it. Run{" "}
          <span className="mono">sudo loginctl enable-linger {probe!.user}</span> on {host.name} to keep them running.
        </>
      ),
    });
  }
  return [...list, ...agentProblems(host, agents)];
}

/** The agents on a server that need the person, an update first. */
function agentProblems(host: Host, { found, busy, change }: HostAgentsState): Problem[] {
  return agentsInNeed(found ?? []).map((agent) =>
    agent.state === "outdated"
      ? {
          tone: "warn",
          step: "agents",
          warning: true,
          text: `${agent.name} needs an update. Its Pinrail skill and hooks are from an older version.`,
          action: {
            label: "Update",
            name: `Update ${agent.name} on ${host.name}`,
            onClick: () => void change(agent, true),
            busy: busy !== null,
          },
        }
      : {
          tone: "warn",
          step: "agents",
          warning: true,
          text: `${agent.name} does not report its status to Pinrail.`,
          action: {
            label: "Set up reporting",
            name: `Set up ${agent.name} on ${host.name}`,
            onClick: () => void change(agent, true),
            busy: busy !== null,
          },
        },
  );
}

/** Try again, shown for a moment at least, and whether the person tried
 *  since the server became unreachable. */
export function useTryAgain(host: Host, onTryAgain: () => Promise<void>) {
  const [trying, setTrying] = useState(false);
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
  return { trying: trying && unreachable, tried, tryAgain };
}

/** The problems of this computer: only that another computer uses it. */
export function localProblems(host: Host, onTakeOver: () => void): Problem[] {
  return host.link.state === "taken_over"
    ? [
        {
          tone: "warn",
          step: "pinrail",
          text: "Pinrail on another computer is using this computer as a server. A host works with one computer at a time.",
          action: { label: "Take over", name: `Take over ${host.name}`, onClick: onTakeOver },
        },
      ]
    : [];
}

/** A problem's line: what is wrong in a sentence, what ssh said behind
 *  Show the SSH error, how many other problems there are, and the button
 *  that fixes it. */
export function HostProblem({ problem, more }: { problem: Problem; more?: { count: number; onClick: () => void } }) {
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
      {more ? (
        <button type="button" className="host-more-button" onClick={more.onClick}>
          +{more.count} more
        </button>
      ) : null}
      {problem.action ? (
        <button
          type="button"
          className={`chrome-button ${problem.action.primary ? "button-primary" : ""}`}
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
