import { Check, ChevronDown, Circle, Play, TriangleAlert, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import type { NewSessionInitial } from "../../NewSession";
import { agentsInNeed, type HostAgentsState } from "./HostAgents";
import { HostLogin } from "./HostLogin";
import { installProgress } from "./format";
import { HostProblem, type Problem, type Step } from "./problems";

type Mark = "done" | "warn" | "failed" | "pending";

const MARKS: Record<Mark, ReactNode> = {
  done: <Check size={13} aria-label="Done" />,
  warn: <TriangleAlert size={13} aria-label="Done, with a warning" />,
  failed: <X size={13} aria-label="Failed" />,
  pending: <Circle size={9} aria-label="Not yet" />,
};

/** Whether each step is done, by what the host says, before its problems
 *  are counted. */
function passed(host: Host, agents: HostAgentsState): Record<Step, boolean> {
  const { link } = host;
  const connection = link.connection?.state;
  const answered = connection !== undefined && connection !== "connecting";
  const linked = connection === "ready";
  return {
    reach:
      linked ||
      link.state === "logged_in" ||
      link.state === "login_needed" ||
      (host.kind === "direct" && answered && connection !== "reconnecting"),
    login:
      host.kind === "direct"
        ? linked || connection === "taken_over" || connection === "incompatible"
        : link.state === "logged_in",
    pinrail: linked,
    agents: linked && agents.found !== null,
  };
}

/** What a step that is done says. */
function doneText(step: Step, host: Host, agents: HostAgentsState, route: string | undefined): string {
  const probe = host.link.probe;
  switch (step) {
    case "reach":
      return route ?? (host.kind === "direct" ? "It answers at its address" : "It answers over SSH");
    case "login":
      if (host.kind === "direct") return "This computer is paired with it";
      return probe?.user ? `As ${probe.user}` : "Pinrail logged in";
    case "pinrail":
      return probe?.host_version ? `Pinrail ${probe.host_version} runs there` : "Pinrail runs there";
    case "agents": {
      const found = agents.found ?? [];
      if (found.length === 0) return "No agents found";
      const reporting = found.filter((a) => a.state === "connected" || a.state === "theirs").length;
      return `${found.length} ${found.length === 1 ? "agent" : "agents"}, ${reporting} ${reporting === 1 ? "reports" : "report"} to Pinrail`;
    }
  }
}

/** The steps that make a server ready, at the top of its page: Reached,
 *  Logged in (or Paired), Pinrail and Agents. The first step that failed is
 *  open, with what went wrong and the button that fixes it, and the steps
 *  after it wait. A warning stays on its step. Once every step is done
 *  without a warning, the steps fold into one line. */
export function HostSteps({
  host,
  problems,
  agents,
  route,
  loggingIn,
  onLoginDone,
}: {
  host: Host;
  problems: Problem[];
  agents: HostAgentsState;
  /** how the server is reached, once it is connected */
  route: string | undefined;
  loggingIn: boolean;
  onLoginDone: (loggedIn?: Host) => void;
}) {
  const [open, setOpen] = useState(false);
  const { link } = host;
  const installing = link.state === "logged_in" && link.install === "installing";
  const done = passed(host, agents);
  const order: Step[] = ["reach", "login", "pinrail", "agents"];
  const names: Record<Step, string> = {
    reach: "Reached",
    login: host.kind === "direct" ? "Paired" : "Logged in",
    pinrail: "Pinrail",
    agents: "Agents",
  };
  // the agents that need the person, whose fixes are in the Agents section
  const needs = agentsInNeed(agents.found ?? []);
  let blocked = false;
  let failed = false;
  const steps = order.map((step) => {
    // a step after one that failed or is not done yet waits for it
    const waits = blocked;
    // the login terminal stands in for the problem it fixes
    const own = problems.filter((p) => p.step === step && !(loggingIn && step === "login"));
    const failing = own.filter((p) => !p.warning);
    let mark: Mark;
    // a step's own failure shows after one not done yet, as a server
    // that refuses this computer is not reached, but not after a failure
    if (failed) mark = "pending";
    else if (failing.length || (step === "login" && loggingIn)) mark = "failed";
    else if (blocked) mark = "pending";
    else if (done[step]) mark = own.length || (step === "agents" && needs.length) ? "warn" : "done";
    else mark = "pending";
    if (mark === "failed") failed = true;
    if (mark === "failed" || mark === "pending") blocked = true;
    return { step, mark, waits, own: mark === "pending" ? [] : own };
  });
  const clean = steps.every((s) => s.mark === "done");
  // once agents can start there, the last step offers to start one
  const ready = steps.every((s) => s.mark === "done" || s.mark === "warn") && (agents.found?.length ?? 0) > 0;
  const start = ready ? (
    <button
      type="button"
      className="chrome-button host-steps-start"
      onClick={() =>
        window.dispatchEvent(new CustomEvent<NewSessionInitial>("pinrail:start-agent", { detail: { host: host.id } }))
      }
    >
      <Play size={12} aria-hidden="true" /> Start an agent on {host.name}
    </button>
  ) : null;

  if (clean && !open) {
    return (
      <div className="host-steps-line">
        <button
          type="button"
          className="host-steps-folded"
          aria-expanded={false}
          aria-label="Show the setup steps"
          onClick={() => setOpen(true)}
        >
          {steps.map((s) => (
            <span key={s.step} className="host-step-summary">
              <Check size={13} aria-hidden />
              {s.step === "pinrail" && link.probe?.host_version ? `Pinrail ${link.probe.host_version}` : names[s.step]}
            </span>
          ))}
          <ChevronDown size={14} aria-hidden className="host-steps-chevron" />
        </button>
        {start}
      </div>
    );
  }
  return (
    <ol className="host-steps" aria-label="Setup steps">
      {steps.map(({ step, mark, waits, own }) => (
        <li key={step} className={`host-step is-${mark}`} data-testid={`host-step-${step}`}>
          <span className="host-step-mark">{MARKS[mark]}</span>
          <span className="host-step-name">{names[step]}</span>
          <div className="host-step-body">
            {mark === "done" || mark === "warn" ? (
              <span className="host-step-text">
                {doneText(step, host, agents, route)}
                {step === "agents" && needs.length
                  ? `. ${needs.map((a) => a.name).join(" and ")} ${needs.length === 1 ? "needs" : "need"} you below.`
                  : null}
              </span>
            ) : mark === "pending" ? (
              <span className="host-step-text">
                {step === "pinrail" && installing ? null : waits ? "Waits for the step before" : "Checking…"}
              </span>
            ) : null}
            {step === "pinrail" && installing ? <InstallLine host={host} /> : null}
            {step === "login" && loggingIn ? <HostLogin host={host} onDone={onLoginDone} /> : null}
            {own.map((problem, i) => (
              <HostProblem key={i} problem={problem} />
            ))}
            {step === "agents" ? start : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** How far an install got, inside the Pinrail step. */
function InstallLine({ host }: { host: Host }) {
  const progress = installProgress(host);
  return (
    <div className="host-install-progress" role="status">
      <span>{progress.text}</span>
      <progress aria-label={progress.text} max={1} {...(progress.share === null ? {} : { value: progress.share })} />
    </div>
  );
}
