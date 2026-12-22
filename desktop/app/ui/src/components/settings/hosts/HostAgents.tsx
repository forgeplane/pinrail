import { AgentIcon } from "@pinrail/agent-icons";
import { Ellipsis, Unplug } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host, type HostAgent } from "../../../api/runtime";
import { PopoverMenu } from "../../PopoverMenu";
import { useAgents } from "../AgentsSection";
import { SettingsGroup } from "../layout";
import { HostProblem, type Problem } from "./problems";

/** What each state of an agent is called. */
const AGENT_STATE: Record<HostAgent["state"], string> = {
  connected: "Connected",
  outdated: "Update available",
  absent: "Not connected",
  theirs: "Has its own skill",
};

/** What each state of an agent means, shown when the pointer rests on it. */
const AGENT_NOTE: Record<HostAgent["state"], string> = {
  connected: "Pinrail shows its status: working, waiting for you or finished.",
  absent: "Pinrail can start it, but cannot show its status.",
  outdated: "Its Pinrail skill and hooks are from an older version.",
  theirs: "It has a pinrail skill of your own, which Pinrail leaves alone.",
};

/** The agents on a connected server, as the host lists them, and a change
 *  to one: connecting it, updating it, or disconnecting it. Changing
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

/** An agent on a host's page: its icon, its name, its state, and what can
 *  be done about it. */
function AgentLine({ agent, children }: { agent: Pick<HostAgent, "id" | "name" | "state">; children?: ReactNode }) {
  return (
    <li className="host-page-item" data-testid={`host-agent-${agent.id}`}>
      <AgentIcon requestedBy={agent.id} size={18} />
      <span className="host-agent-name">{agent.name}</span>
      <span className={`host-agent-state is-${agent.state}`} title={AGENT_NOTE[agent.state]}>
        {AGENT_STATE[agent.state]}
      </span>
      {children ? <span className="host-row-actions">{children}</span> : null}
    </li>
  );
}

/** The agents found on a connected server, for its page, each with Connect
 *  or Update where it needs it, and Disconnect in its menu. */
export function HostAgentList({
  host,
  state,
  warnings,
}: {
  host: Host;
  state: HostAgentsState;
  /** what to know about the agents there, under the list */
  warnings: Problem[];
}) {
  const { found, problem, busy, change } = state;
  const [menu, setMenu] = useState<{ anchor: HTMLElement; agent: HostAgent } | null>(null);
  return (
    <SettingsGroup caption="Agents">
      {!found ? null : found.length ? (
        <ul className="host-page-list" aria-label={`Agents on ${host.name}`}>
          {found.map((agent) => {
            const needs = agent.state === "absent" || agent.state === "outdated";
            const connected = agent.state === "connected" || agent.state === "outdated";
            return (
              <AgentLine key={agent.id} agent={agent}>
                {needs ? (
                  <button
                    type="button"
                    className="chrome-button"
                    aria-label={`${agent.state === "absent" ? "Connect" : "Update"} ${agent.name}`}
                    disabled={busy !== null}
                    onClick={() => void change(agent, true)}
                  >
                    {agent.state === "absent" ? "Connect" : "Update"}
                  </button>
                ) : null}
                {connected ? (
                  <button
                    type="button"
                    className="host-text-button"
                    aria-label={`More actions for ${agent.name}`}
                    aria-haspopup="menu"
                    aria-expanded={false}
                    disabled={busy !== null}
                    onClick={(event) => setMenu(menu ? null : { anchor: event.currentTarget, agent })}
                  >
                    <Ellipsis size={15} aria-hidden />
                  </button>
                ) : null}
              </AgentLine>
            );
          })}
        </ul>
      ) : (
        <p className="host-page-empty">
          No agents were found on {host.name}. Install one there, and Pinrail finds it the next time it connects.
        </p>
      )}
      {problem ? <p className="host-page-empty host-agents-error">{problem}</p> : null}
      {warnings.map((warning, i) => (
        <HostProblem key={i} problem={warning} />
      ))}
      {menu ? (
        <PopoverMenu
          anchor={menu.anchor}
          label={`Actions for ${menu.agent.name}`}
          align="right"
          entries={[{ label: "Disconnect", icon: Unplug, danger: true, onPick: () => void change(menu.agent, false) }]}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </SettingsGroup>
  );
}

/** What the agents on this computer are grouped under, by state. */
const GROUPS: [HostAgent["state"], string][] = [
  ["outdated", "Update available"],
  ["connected", "Connected"],
  ["theirs", "Have their own skill"],
  ["absent", "Not connected"],
];

/** The agents on this computer, for its page, by whether they are
 *  connected. They are set up in Settings › Agents. Only the desktop app can look for them. */
export function LocalAgentList() {
  const { agents } = useAgents(true);
  const found = agents?.filter((a) => a.found);
  return (
    <SettingsGroup
      caption="Agents"
      action={
        <button
          type="button"
          className="host-link"
          onClick={() => window.dispatchEvent(new CustomEvent("pinrail:settings", { detail: "agents" }))}
        >
          Agent settings
        </button>
      }
    >
      {found?.length ? (
        GROUPS.map(([state, label]) => {
          const agents = found.filter((a) => a.state === state);
          return agents.length ? (
            <div key={state} className={`host-agent-group is-${state}`}>
              <span className="host-fact-name" title={AGENT_NOTE[state]}>
                {label}
              </span>
              <ul aria-label={label}>
                {agents.map((agent) => (
                  <li key={agent.id}>
                    <AgentIcon requestedBy={agent.id} size={16} />
                    <span>{agent.name}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null;
        })
      ) : (
        <p className="host-page-empty">
          {found
            ? "No agents were found on this computer."
            : "The agents on this computer are set up in Settings › Agents."}
        </p>
      )}
    </SettingsGroup>
  );
}
