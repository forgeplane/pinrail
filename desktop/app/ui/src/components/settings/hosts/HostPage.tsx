import { Laptop, Server } from "lucide-react";
import type { ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import { HostAgentList, useHostAgents } from "./HostAgents";
import { HostDevices } from "./HostDevices";
import { HostRoute } from "./HostRoute";
import { HostState } from "./HostState";
import { HostSteps } from "./HostSteps";
import { stateOf, systemName } from "./format";
import { useHostsEvery } from "./polling";
import { HostProblem, localProblems, problems, useTryAgain, type HostActions } from "./problems";

/** A line of a section on a server's page: a name, a value with a line
 *  under it, and a button. */
function Fact({ name, value, note, action }: { name: string; value: ReactNode; note?: string; action?: ReactNode }) {
  return (
    <div className="host-fact">
      <span className="host-fact-name">{name}</span>
      <span className="host-fact-value">
        {value}
        {note ? <small>{note}</small> : null}
      </span>
      {action ?? <span />}
    </div>
  );
}

/** This computer's page in Settings › Hosts: its state, and the problem
 *  of another computer using it as a server, with Take over. */
export function LocalHostPage({ host, actions }: { host: Host; actions: HostActions }) {
  const state = stateOf(host);
  return (
    <div className="host-page" data-testid="host-page-local">
      <div className="host-page-head">
        <span className="settings-row-icon">
          <Laptop size={17} />
        </span>
        <div className="host-row-text">
          <h3 className="host-page-name">{host.name}</h3>
          <div className="settings-desc">Agents you start run here unless you choose a server.</div>
        </div>
        <HostState {...state} />
      </div>
      {localProblems(host, actions.onTakeOver).map((problem, i) => (
        <HostProblem key={i} problem={problem} />
      ))}
      <SettingsGroup caption="Agents">
        <Fact
          name="Agents"
          value="The agents on this computer are set up in Settings › Agents."
          action={
            <button
              type="button"
              className="chrome-button"
              onClick={() => window.dispatchEvent(new CustomEvent("pinrail:settings", { detail: "agents" }))}
            >
              Open Agents
            </button>
          }
        />
      </SettingsGroup>
    </div>
  );
}

/** A server's page in Settings › Hosts: its state, the steps that make it
 *  ready with every problem and the button that fixes it, its agents, how
 *  it is connected, the devices paired with it, and Uninstall and Remove. */
export function HostPage({ host, loggingIn, actions }: { host: Host; loggingIn: boolean; actions: HostActions }) {
  const { trying, tried, tryAgain } = useTryAgain(host, actions.onTryAgain);
  const state = trying ? { label: "Checking…", tone: "neutral" as const } : stateOf(host);
  const { link } = host;
  const probe = link.probe;
  const linked = link.connection?.state === "ready";
  const agents = useHostAgents(host, linked && link.install !== "uninstalling");
  const installing = link.state === "logged_in" && link.install === "installing";
  useHostsEvery(installing ? 500 : null);
  const list = installing
    ? []
    : problems(
        host,
        { ...actions, onTryAgain: tryAgain, trying, tried },
        // the agents' own section offers their fixes
        { ...agents, found: null },
        true,
      );
  const system = probe?.system ? `${systemName(probe.system)} ${probe.arch}` : null;
  const version = probe?.host_version ?? null;
  const uninstallable =
    linked && host.kind === "ssh" && link.install !== "installing" && link.install !== "uninstalling";
  return (
    <div className="host-page" data-testid={`host-page-${host.id}`}>
      <div className="host-page-head">
        <span className="settings-row-icon">
          <Server size={17} />
        </span>
        <div className="host-row-text">
          <h3 className="host-page-name">{host.name}</h3>
          <div className="settings-desc">
            {host.kind === "direct" ? "Paired with a code" : <span className="mono">{host.target}</span>}
          </div>
        </div>
        <HostState {...state} />
        <button type="button" className="chrome-button" onClick={actions.onRename}>
          Rename
        </button>
      </div>
      <HostSteps
        host={host}
        problems={list}
        agents={agents}
        route={linked ? stateOf(host).detail : undefined}
        loggingIn={loggingIn}
        onLoginDone={actions.onLoginDone}
      />
      <HostAgentList host={host} state={agents} linked={linked} />
      <SettingsGroup caption="Connection">
        <HostRoute host={host} linked={linked} onChanged={actions.onChanged} />
        {system ? <Fact name="System" value={system} /> : null}
        {probe ? (
          <Fact
            name="Pinrail"
            value={version ?? "Not installed"}
            action={
              link.state === "logged_in" && link.install === "current" ? (
                <button type="button" className="chrome-button" onClick={actions.onInstall}>
                  Reinstall
                </button>
              ) : undefined
            }
          />
        ) : null}
      </SettingsGroup>
      <HostDevices host={host} linked={linked} />
      <SettingsGroup caption="Remove">
        {uninstallable ? (
          <Fact
            name="Uninstall"
            value={`Delete Pinrail from ${host.name}.`}
            note="Its agents and terminals stop."
            action={
              <button type="button" className="chrome-button host-danger-button" onClick={actions.onUninstall}>
                Uninstall Pinrail
              </button>
            }
          />
        ) : null}
        <Fact
          name="Remove"
          value={`Remove ${host.name} from Pinrail.`}
          note="Its sessions stay in Pinrail, and you can add it again later."
          action={
            <button type="button" className="chrome-button host-danger-button" onClick={actions.onRemove}>
              Remove {host.name}
            </button>
          }
        />
      </SettingsGroup>
    </div>
  );
}
