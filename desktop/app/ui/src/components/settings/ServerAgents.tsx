// The agents on the connected servers, for Settings › Agents: each agent
// card lists the servers it is on, and a server's menu sets up, updates or
// stops its reporting there.

import { ArrowUp, Check, Plug, Unplug } from "lucide-react";
import { useEffect, useState } from "react";
import { errorMessage } from "../../api/client";
import { runtime, type Host, type HostAgent } from "../../api/runtime";
import { PopoverMenu } from "../PopoverMenu";

export type ServerAgents = { host: Host; agents: HostAgent[] };

/** The servers connected now, each with the agents found on it. */
async function listServers(): Promise<ServerAgents[]> {
  const hosts = await runtime.hosts().catch(() => [] as Host[]);
  const linked = hosts.filter((h) => h.kind !== "local" && h.link.connection?.state === "ready");
  return Promise.all(
    linked.map(async (host) => ({
      host,
      agents: (await runtime.hostAgents(host.id).catch(() => [] as HostAgent[])).filter((a) => a.found),
    })),
  );
}

/** The servers connected now, each with the agents found on it, and a
 *  change to one agent on one server. */
export function useServerAgents(open: boolean) {
  const [servers, setServers] = useState<ServerAgents[]>([]);
  // `host:agent` of the change on its way
  const [busy, setBusy] = useState<string | null>(null);
  // what went wrong with the last change, and the agent it was for
  const [problem, setProblem] = useState<{ agent: string; text: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void listServers().then((listed) => {
      if (live) setServers(listed);
    });
    return () => {
      live = false;
    };
  }, [open]);

  const change = async (host: Host, agent: string, connect: boolean) => {
    setBusy(`${host.id}:${agent}`);
    setProblem(null);
    try {
      const agents = await (connect
        ? runtime.connectHostAgent(host.id, agent)
        : runtime.disconnectHostAgent(host.id, agent));
      setServers((all) =>
        all.map((s) => (s.host.id === host.id ? { host, agents: agents.filter((a) => a.found) } : s)),
      );
    } catch (e) {
      setProblem({ agent, text: `${host.name}: ${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  };

  /** The agents with an update, on every server. */
  const outdated = servers.flatMap(({ host, agents }) =>
    agents.filter((a) => a.state === "outdated").map((a) => ({ host, agent: a.id })),
  );

  return { servers, busy, problem, change, outdated };
}

export type ServerAgentsState = ReturnType<typeof useServerAgents>;

const MARK: Record<HostAgent["state"], { label: string; icon: typeof Check | null }> = {
  connected: { label: "reports to Pinrail", icon: Check },
  outdated: { label: "update available", icon: ArrowUp },
  absent: { label: "does not report", icon: null },
  theirs: { label: "has its own skill", icon: null },
};

/** The servers an agent is on, a button each with a mark for its state:
 *  a check when it reports to Pinrail, an arrow when an update is
 *  available. A server's button opens what can be done there. */
export function AgentServers({ agent, state }: { agent: string; state: ServerAgentsState }) {
  const [menu, setMenu] = useState<{ anchor: HTMLElement; server: ServerAgents; on: HostAgent } | null>(null);
  const on = state.servers.flatMap((server) => {
    const found = server.agents.find((a) => a.id === agent);
    return found ? [{ server, found }] : [];
  });
  if (!on.length) return null;
  return (
    <div className="agent-servers" data-testid={`agent-servers-${agent}`}>
      <span className="agent-servers-label">On servers</span>
      {on.map(({ server, found }) => {
        const mark = MARK[found.state];
        const Icon = mark.icon;
        const busy = state.busy === `${server.host.id}:${agent}`;
        return (
          <button
            key={server.host.id}
            type="button"
            className={`agent-server is-${found.state}`}
            aria-label={`${server.host.name}, ${mark.label}`}
            title={`${server.host.name}: ${mark.label}`}
            disabled={busy || found.state === "theirs"}
            onClick={(event) => setMenu({ anchor: event.currentTarget, server, on: found })}
          >
            {busy ? `${server.host.name}…` : server.host.name}
            {Icon && !busy ? <Icon size={11} strokeWidth={2.5} aria-hidden="true" /> : null}
          </button>
        );
      })}
      {state.problem?.agent === agent ? <span className="agent-servers-problem">{state.problem.text}</span> : null}
      {menu ? (
        <PopoverMenu
          anchor={menu.anchor}
          label={`${menu.on.name} on ${menu.server.host.name}`}
          entries={[
            ...(menu.on.state === "absent"
              ? [{ label: "Set up reporting", icon: Plug, onPick: () => state.change(menu.server.host, agent, true) }]
              : []),
            ...(menu.on.state === "outdated"
              ? [{ label: "Update", icon: ArrowUp, onPick: () => state.change(menu.server.host, agent, true) }]
              : []),
            ...(menu.on.state === "connected" || menu.on.state === "outdated"
              ? [
                  {
                    label: "Stop reporting",
                    icon: Unplug,
                    onPick: () => state.change(menu.server.host, agent, false),
                    danger: true,
                  },
                ]
              : []),
          ]}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}
