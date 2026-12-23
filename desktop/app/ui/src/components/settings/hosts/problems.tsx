import { TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import { onWindows as appOnWindows } from "../../../lib/platform";
import { ServerCommand } from "./ServerCommand";
import {
  holderLine,
  holderOf,
  reconnecting,
  needsLogin,
  sentence,
  sshReason,
  onWindows,
  pairCodeCommand,
  pathHint,
  stopsAtLogout,
} from "./format";

/** What a host's row and its page can do to it; the section carries it out. */
export type HostActions = {
  onLogIn: () => void;
  onLoginDone: () => void;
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
  /** gives the host an icon, or with null the one of its system */
  onIcon: (icon: string | null) => void;
  /** reads the hosts again, after a change on the server's page */
  onChanged: () => void;
  onRemove: () => void;
};

const AND = new Intl.ListFormat("en", { type: "conjunction" });

/** How long Try again shows that it checks, at least. */
const TRYING_SHOWS_MS = 800;

/** The steps that make a server ready, in order: Pinrail reaches it, logs
 *  in to it or is paired with it, runs on it, and finds its agents. */
export type Step = "reach" | "login" | "pinrail" | "agents";

/** A problem of a server and the button that fixes it, if one does. */
export type Problem = {
  tone: "warn" | "danger";
  /** the step it belongs to, on the server's page */
  step: Step;
  /** a problem that does not stop agents from starting, such as a hint */
  warning?: boolean;
  text: ReactNode;
  /** the problem's heading on the server's page, where the server's state
   *  does not say it */
  title?: string;
  /** what the page says in place of `text`, as what ssh said shows there */
  help?: ReactNode;
  /** what ssh said in full */
  ssh?: string;
  action?: { label: string; name: string; onClick: () => void; busy?: boolean; primary?: boolean };
};

/** The problems of a server, most pressing first: what stops agents from
 *  starting there, then what can lose work. */
export function problems(
  host: Host,
  actions: Omit<HostActions, "onTryAgain"> & { onTryAgain: () => void; trying: boolean; tried: boolean },
  /** the page shows every problem, a session's header leaves out the PATH hint */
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
      // on Windows, a server that asks for a password needs a key instead
      help: appOnWindows
        ? "This computer does not trust the server's host key yet. Log in to accept it, in a terminal that opens here."
        : "This server asks for a password or a code. You log in once, in a terminal that opens here.",
      ssh: link.message,
      action: { label: "Log in", name: `Log in to ${host.name}`, onClick: actions.onLogIn, primary: true },
    });
  } else if (link.needs_key) {
    list.push({
      tone: "warn",
      step: "login",
      text: "This server does not accept an SSH key of yours. Pinrail on Windows cannot log in with a password or a code.",
      help: (
        <>
          Pinrail on Windows cannot log in with a password or a code. Add your public key to{" "}
          <span className="mono">~/.ssh/authorized_keys</span> on the server, then try again. If the key has a
          passphrase, also run <span className="mono">ssh-add</span> on this computer. To connect without a key, remove
          this server and add it with <b>Pair with a code</b>.
        </>
      ),
      ssh: link.message,
      action: {
        label: actions.trying ? "Trying…" : "Try again",
        name: `Try ${host.name} again`,
        onClick: actions.onTryAgain,
        busy: actions.trying,
      },
    });
  } else if (link.state === "unreachable") {
    list.push({
      tone: "danger",
      step: "reach",
      text: `Pinrail ${actions.tried ? "still cannot" : "cannot"} reach this server${why}`,
      title: `${host.name} ${actions.tried ? "still cannot" : "cannot"} be reached`,
      help: "Check that the server is on, and that this computer can reach its network.",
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
      title: `${host.name} refuses this computer`,
      text: (
        <>
          The server keeps refusing this computer, as it does when another computer removed it from the devices paired
          with the server. To pair again, run this on {host.name}, choose Pair again and paste the link it prints:
          <ServerCommand command={pairCodeCommand(onWindows(host))} />
        </>
      ),
      action: pairAgain,
    });
  } else if (dropped) list.push({ tone: "warn", step: "reach", text: dropped });
  if (link.connection?.state === "taken_over") {
    list.push({
      tone: "warn",
      step: "pinrail",
      text: `${holderLine(host)} A server works with one computer at a time.`,
      action: takeOver(host, actions.onTakeOver),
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
          <ServerCommand command={pairCodeCommand(onWindows(host))} />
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
      title: `${host.name} has a newer Pinrail than this app`,
      text: "This server has a newer Pinrail than this app. Update this app to connect to it.",
      help: "Update this app to connect to it.",
      action: tryAgain,
    });
  } else if (host.kind === "direct" && link.install === "upgrade" && link.upgrade_command) {
    list.push({
      tone: "warn",
      step: "pinrail",
      title: `Pinrail on ${host.name} needs an upgrade`,
      text: (
        <>
          This server has an older Pinrail than this app. Run this{" "}
          {onWindows(host) ? "in PowerShell as an administrator " : ""}on {host.name} to upgrade it:
          <ServerCommand command={link.upgrade_command} />
        </>
      ),
      action: incompatible ? tryAgain : undefined,
    });
  }
  if (link.state !== "logged_in") return list;
  const probe = link.probe;
  if (link.probe_error) {
    list.push({
      tone: "danger",
      step: "pinrail",
      title: `Pinrail could not check ${host.name}`,
      text: link.probe_error,
    });
  } else if (probe && !probe.supported) {
    list.push({
      tone: "danger",
      step: "pinrail",
      text: `${probe.system} ${probe.arch} is not supported. Pinrail runs on Linux, macOS and Windows, on x86-64 and arm64.`,
    });
  }
  if (link.install === "needed") {
    list.push({
      tone: "warn",
      step: "pinrail",
      title: `Install Pinrail on ${host.name}`,
      text: "Pinrail is not installed on this server. Install it to start agents there.",
      help: (
        <>
          {probe?.agents.length ? `Pinrail found ${AND.format(probe.agents.map((a) => a.label))} there. ` : null}
          Install Pinrail to start agents there from this computer. It goes in{" "}
          {onWindows(host) ? (
            <>
              <span className="mono">%LOCALAPPDATA%\dev.pinrail.desktop\bin</span>, with a copy of the command line in{" "}
              <span className="mono">%USERPROFILE%\.local\bin</span>, and needs no administrator rights.
            </>
          ) : (
            <>
              <span className="mono">~/.local/share/pinrail/bin</span>, with a link in{" "}
              <span className="mono">~/.local/bin</span>, and needs no root access.
            </>
          )}
        </>
      ),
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
      title: `Pinrail on ${host.name} needs an upgrade`,
      text: `This server has Pinrail ${probe?.host_version ?? "of an older version"}, and this app needs a newer one. Agents on the server keep running while it is upgraded.`,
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
      text: onWindows(host) ? (
        <>
          The PATH on {host.name} does not lead to Pinrail's <span className="mono">pinrail</span>. Add{" "}
          <span className="mono">%USERPROFILE%\.local\bin</span> to the start of your user PATH in the Windows settings,
          so that agents you start yourself can report to Pinrail.
        </>
      ) : (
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
  return list;
}

/** Try again, shown for a moment at least, and whether the person tried
 *  since the server became unreachable or refused their key. */
export function useTryAgain(host: Host, onTryAgain: () => Promise<void>) {
  const [trying, setTrying] = useState(false);
  const [tried, setTried] = useState(false);
  const unreachable = host.link.state === "unreachable" || !!host.link.needs_key;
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

/** Take over, or Take back for a host that another computer took. */
const takeOver = (host: Host, onClick: () => void) =>
  holderOf(host)?.lost
    ? { label: "Take back", name: `Take back ${host.name}`, onClick }
    : { label: "Take over", name: `Take over ${host.name}`, onClick };

/** The problems of this computer: only that another computer uses it. */
export function localProblems(host: Host, onTakeOver: () => void): Problem[] {
  return host.link.state === "taken_over"
    ? [
        {
          tone: "warn",
          step: "pinrail",
          text: `${holderLine(host)} A host works with one computer at a time.`,
          action: takeOver(host, onTakeOver),
        },
      ]
    : [];
}

/** The button that fixes a problem. */
export function ProblemButton({ action, primary }: { action: NonNullable<Problem["action"]>; primary?: boolean }) {
  return (
    <button
      type="button"
      className={`chrome-button ${primary || action.primary ? "button-primary" : ""}`}
      aria-label={action.name}
      disabled={action.busy}
      onClick={action.onClick}
    >
      {action.label}
    </button>
  );
}

/** A problem's line: what is wrong in a sentence, and the button that
 *  fixes it. */
export function HostProblem({ problem }: { problem: Problem }) {
  return (
    <div className={`host-problem is-${problem.tone}`}>
      <TriangleAlert size={15} aria-hidden />
      <div className="host-problem-text">
        <p>{problem.text}</p>
      </div>
      {problem.action ? <ProblemButton action={problem.action} /> : null}
    </div>
  );
}
