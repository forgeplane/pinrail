import { Check, X } from "lucide-react";
import type { Host } from "../../../api/runtime";
import { HostLogin } from "./HostLogin";
import { installing as installingWord, installProgress, stateSentence, type Install } from "./format";
import { ProblemButton, type Problem, type Step } from "./problems";

const ORDER: Step[] = ["reach", "login", "pinrail", "agents"];

/** The step a server is at while it is set up or something stops it, or
 *  null when nothing does: the login or the install under way, else the
 *  first step with a problem that is more than a warning. */
export function stepAt(host: Host, problems: Problem[], loggingIn: boolean): Step | null {
  if (loggingIn) return "login";
  if (host.link.state === "logged_in" && host.link.install === "installing") return "pinrail";
  return ORDER.find((step) => problems.some((p) => p.step === step && !p.warning)) ?? null;
}

/** The steps that make a server ready, in a line with the step it is at,
 *  and under them, in the same card, what that step needs: what is wrong with the button that
 *  fixes it, the login, or how far the install got. */
export function HostSteps({
  host,
  at,
  problems,
  loggingIn,
  install,
  onLoginDone,
}: {
  host: Host;
  at: Step;
  problems: Problem[];
  loggingIn: boolean;
  /** the last install started here, if one was */
  install: Install | undefined;
  onLoginDone: () => void;
}) {
  const direct = host.kind === "direct";
  // each step's name, and what it is called once it is done
  const names: Record<Step, [string, string]> = {
    reach: ["Reach", "Reached"],
    login: direct ? ["Pair", "Paired"] : ["Log in", "Logged in"],
    pinrail: ["Pinrail", "Pinrail"],
    agents: ["Agents", "Agents"],
  };
  const installing = !loggingIn && host.link.state === "logged_in" && host.link.install === "installing";
  const own = loggingIn || installing ? [] : problems.filter((p) => p.step === at && !p.warning);
  const installProblem = at === "pinrail" && own.length > 0 ? (install?.problem ?? null) : null;
  const failed = installProblem !== null || own.some((p) => p.tone === "danger");
  return (
    <div className="host-panel">
      <ol className="host-track" aria-label="Setup steps">
        {ORDER.map((step, i) => {
          const mark = step === at ? (failed ? "failed" : "current") : i < ORDER.indexOf(at) ? "done" : "pending";
          return (
            <li
              key={step}
              className={`is-${mark}`}
              aria-current={step === at ? "step" : undefined}
              data-testid={`host-step-${step}`}
            >
              <i aria-hidden>{mark === "done" ? <Check size={14} /> : mark === "failed" ? <X size={12} /> : i + 1}</i>
              <span>{names[step][mark === "done" ? 1 : 0]}</span>
            </li>
          );
        })}
      </ol>
      <div className="host-panel-body">
        {loggingIn ? <HostLogin host={host} onDone={onLoginDone} /> : null}
        {installing ? <InstallLine host={host} title={`${installingWord(install)} Pinrail on ${host.name}`} /> : null}
        {own.map((problem, i) => (
          <div key={i} className="host-panel-problem">
            <h4>{problem.title ?? stateSentence(host)}</h4>
            <div className="host-panel-text">{problem.help ?? problem.text}</div>
            {problem.ssh ? <pre>{problem.ssh}</pre> : null}
            {i === 0 && installProblem ? <p className="notice notice-danger">{installProblem}</p> : null}
            {problem.action ? (
              <div className="host-panel-actions">
                <ProblemButton action={problem.action} primary />
                {at === "reach" && host.link.next_try_in !== undefined ? (
                  <span>Pinrail also tries again on its own.</span>
                ) : null}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

/** How far an install got. */
function InstallLine({ host, title }: { host: Host; title: string }) {
  const progress = installProgress(host);
  return (
    <div className="host-panel-problem host-install-progress" role="status">
      <h4>{title}</h4>
      <span>{progress.text}</span>
      <progress aria-label={progress.text} max={1} {...(progress.share === null ? {} : { value: progress.share })} />
    </div>
  );
}
