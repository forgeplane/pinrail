import { useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostAgent } from "../../../api/runtime";
import { HostState } from "./HostRow";
import type { Tone } from "./format";

/** What each state of an agent on a server is called. */
const AGENT_STATE: Record<HostAgent["state"], string> = {
  connected: "Reports to Pinrail",
  outdated: "Update available",
  absent: "Does not report",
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

/** What each state of an agent is called in the folded line. */
const AGENT_SHORT: Record<HostAgent["state"], string> = {
  connected: "reports",
  outdated: "update available",
  absent: "does not report",
  theirs: "has its own skill",
};

/** The agents on a connected server, as the host lists them, and a change
 *  to one: setting up its reporting, updating it, or stopping it. Changing
 *  one writes or removes the app's skill and the hooks that report the
 *  agent's status on the server. */
export function useHostAgents(host: Host, linked: boolean) {
  const [agents, setAgents] = useState<HostAgent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // the agent whose change is on its way
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (!linked) return;
    runtime.hostAgents(host.id).then(setAgents, (e: unknown) => setProblem(errorMessage(e)));
  }, [host.id, linked]);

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

  const found = linked && agents ? agents.filter((a) => a.found) : null;
  return { found, problem, busy, change };
}

export type HostAgentsState = ReturnType<typeof useHostAgents>;

/** The agents that need the person: those with an update first, then
 *  those that do not report. */
export const agentsInNeed = (found: HostAgent[]) => [
  ...found.filter((a) => a.state === "outdated"),
  ...found.filter((a) => a.state === "absent"),
];

/** The agents found on a connected server, folded into a line that counts
 *  them and names their states. Unfolded, each agent has its state and Set
 *  up reporting, Update or Stop reporting. */
export function HostAgents({ host, state }: { host: Host; state: HostAgentsState }) {
  const { found, problem, busy, change } = state;
  if (found === null) {
    return problem ? <p className="host-agents-line host-agents-error">{problem}</p> : null;
  }
  if (found.length === 0) return null;
  const needs = agentsInNeed(found);
  const count = `${found.length} ${found.length === 1 ? "agent" : "agents"}`;
  return (
    <div className="host-agents-fold">
      <details>
        <summary data-testid="host-agents-line">
          <span className="host-agents-count">{count}</span>
          {found.every((a) => a.state === "connected") && found.length > 1 ? (
            <span>· all report</span>
          ) : (
            found.map((a) => (
              <span key={a.id} className={needs.includes(a) ? "is-need" : undefined}>
                · {a.name} {AGENT_SHORT[a.state]}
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
                    aria-label={`${agent.state === "absent" ? "Set up reporting for" : "Update"} ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, true)}
                  >
                    {agent.state === "absent" ? "Set up reporting" : "Update"}
                  </button>
                ) : null}
                {agent.state === "connected" || agent.state === "outdated" ? (
                  <button
                    type="button"
                    className="host-text-button"
                    aria-label={`Stop reporting for ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, false)}
                  >
                    Stop reporting
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </details>
      {problem ? <p className="host-agents-error">{problem}</p> : null}
    </div>
  );
}
