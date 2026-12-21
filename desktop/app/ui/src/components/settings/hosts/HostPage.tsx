import { ChevronLeft, Server } from "lucide-react";
import type { ReactNode } from "react";
import type { Host } from "../../../api/runtime";
import { SettingsGroup } from "../layout";
import { HostAgentList, useHostAgents } from "./HostAgents";
import { HostDevices } from "./HostDevices";
import { HostLogin } from "./HostLogin";
import { HostState } from "./HostState";
import { installProgress, stateOf, systemName } from "./format";
import { useHostsEvery } from "./polling";
import { HostProblem, problems, useTryAgain, type HostActions } from "./problems";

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

/** A server's page in Settings › Hosts: its state and every problem with
 *  the button that fixes it, its agents, how it is connected, the devices
 *  paired with it, and Uninstall and Remove. */
export function HostPage({
  host,
  loggingIn,
  actions,
  onBack,
}: {
  host: Host;
  loggingIn: boolean;
  actions: HostActions;
  onBack: () => void;
}) {
  const { trying, tried, tryAgain } = useTryAgain(host, actions.onTryAgain);
  const state = trying ? { label: "Checking…", tone: "neutral" as const } : stateOf(host);
  const { link } = host;
  const probe = link.probe;
  const linked = link.connection?.state === "ready";
  const agents = useHostAgents(host, linked && link.install !== "uninstalling");
  const installing = link.state === "logged_in" && link.install === "installing";
  useHostsEvery(installing ? 500 : null);
  const progress = installing ? installProgress(host) : null;
  const list =
    loggingIn || installing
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
      <button type="button" className="host-page-back" aria-label="Back to Hosts" onClick={onBack}>
        <ChevronLeft size={15} /> Hosts
      </button>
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
      {progress ? (
        <div className="host-install-progress" role="status">
          <span>{progress.text}</span>
          <progress
            aria-label={progress.text}
            max={1}
            {...(progress.share === null ? {} : { value: progress.share })}
          />
        </div>
      ) : null}
      {loggingIn ? <HostLogin host={host} onDone={actions.onLoginDone} /> : null}
      {list.length ? (
        <div className="host-page-problems">
          {list.map((problem, i) => (
            <HostProblem key={i} problem={problem} />
          ))}
        </div>
      ) : null}
      <HostAgentList host={host} state={agents} linked={linked} />
      <SettingsGroup caption="Connection">
        <Fact
          name="Route"
          value={linked ? (stateOf(host).detail ?? "Connected") : "Not connected"}
          note={linked ? "Pinrail can connect directly over Tailscale, the local network or a VPN." : undefined}
          action={
            linked ? (
              <button type="button" className="chrome-button" onClick={actions.onDirect}>
                Direct connection
              </button>
            ) : undefined
          }
        />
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
