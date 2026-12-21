import { useEffect, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostAgent } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import { HostState } from "./HostState";
import type { Tone } from "./format";

/** What each state of an agent on a server is called. */
const AGENT_STATE: Record<HostAgent["state"], string> = {
  connected: "Reports to Pinrail",
  outdated: "Update available",
  absent: "Does not report",
  theirs: "Has its own skill",
};

/** What each state of an agent means, under its name. */
const AGENT_NOTE: Record<HostAgent["state"], string> = {
  connected: "Pinrail shows its status: working, waiting for you or finished.",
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

/** The agents on a server, for its page: each found agent with its state
 *  and Set up reporting, Update or Stop reporting once the server is
 *  connected, and only their names before. */
export function HostAgentList({ host, state, linked }: { host: Host; state: HostAgentsState; linked: boolean }) {
  const { found, problem, busy, change } = state;
  const probed = host.link.probe?.agents ?? [];
  return (
    <SettingsGroup caption={`Agents on ${host.name}`}>
      {linked && found ? (
        found.length ? (
          <ul className="host-page-list" aria-label={`Agents on ${host.name}`}>
            {found.map((agent) => (
              <li key={agent.id} className="host-page-item" data-testid={`host-agent-${agent.id}`}>
                <div className="host-agent-text">
                  <span className="host-agent-name">{agent.name}</span>
                  <span className="host-agent-note">{AGENT_NOTE[agent.state]}</span>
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
        ) : (
          <p className="host-page-empty">
            No agents were found on {host.name}. Install one there, and Pinrail finds it the next time it connects.
          </p>
        )
      ) : linked ? null : probed.length ? (
        <p className="host-page-empty">
          {probed.map((a) => a.label).join(", ")}. Pinrail shows whether they report once it connects to {host.name}.
        </p>
      ) : (
        <p className="host-page-empty">Pinrail lists the agents on {host.name} once it connects to it.</p>
      )}
      {problem ? <p className="host-page-empty host-agents-error">{problem}</p> : null}
    </SettingsGroup>
  );
}
