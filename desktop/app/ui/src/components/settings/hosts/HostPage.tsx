import { Ellipsis, PackageX, Pencil, Plus, RefreshCw, SquareTerminal, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Host, Shell } from "../../../api/runtime";
import { openTerminal } from "../../../lib/shells";
import type { Running } from "../../../lib/useRunning";
import type { NewSessionInitial } from "../../NewSession";
import { PopoverMenu, type MenuEntry } from "../../PopoverMenu";
import { SettingsGroup } from "../layout";
import { HostAgentList, LocalAgentList, useHostAgents } from "./HostAgents";
import { HostDevices } from "./HostDevices";
import { HostRoute } from "./HostRoute";
import { HostRunning } from "./HostRunning";
import { HostSteps, stepAt } from "./HostSteps";
import { HostIcon, hostIconEntry } from "../../HostIcon";
import { HostTerminals } from "./HostTerminals";
import { StateMark } from "./StateMark";
import { stateOf, systemName, type Install, type Tone } from "./format";
import { useHostsEvery } from "./polling";
import { HostProblem, localProblems, problems, useTryAgain, type HostActions } from "./problems";

/** The top of a host's page: its name, its state and facts about it in a
 *  line, New session, and the menu of what is rarely done. */
function HostHead({
  host,
  state,
  facts,
  startable,
  menu,
}: {
  host: Host;
  state: { label: string; tone: Tone; detail?: string };
  facts?: ReactNode;
  startable: boolean;
  menu?: MenuEntry[];
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <div className="host-page-head">
      <div className="host-page-title">
        <h3 className="host-page-name">
          <HostIcon host={host} size={18} />
          {host.name}
        </h3>
        <div className="host-page-facts">
          <span className={`host-page-state is-${state.tone}`}>
            <StateMark tone={state.tone} />
            {state.detail ? `${state.label} ${state.detail}` : state.label}
          </span>
          {facts}
        </div>
      </div>
      {startable ? (
        <button
          type="button"
          className="chrome-button button-primary"
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent<NewSessionInitial>("pinrail:start-agent", { detail: { host: host.id } }),
            )
          }
        >
          <Plus size={13} aria-hidden /> New session
        </button>
      ) : null}
      {menu ? (
        <button
          type="button"
          className="chrome-button host-more-actions"
          aria-label={`More actions for ${host.name}`}
          aria-haspopup="menu"
          aria-expanded={false}
          onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        >
          <Ellipsis size={15} aria-hidden />
        </button>
      ) : null}
      {menu && anchor ? (
        <PopoverMenu
          anchor={anchor}
          label={`Actions for ${host.name}`}
          entries={menu}
          align="right"
          onClose={() => setAnchor(null)}
        />
      ) : null}
    </div>
  );
}

/** This computer's page in Settings › Hosts: what runs here, its agents,
 *  and the problem of another computer using it as a server. */
export function LocalHostPage({
  host,
  running,
  onStopped,
  shells,
  onReloadShells,
  actions,
  onLeave,
  addFirst,
}: {
  host: Host;
  running: Running[] | null;
  /** reads again what runs, after Stop */
  onStopped: () => Promise<void>;
  /** the terminals open there, and what reads them again */
  shells: Shell[];
  onReloadShells: () => Promise<Shell[]>;
  actions: HostActions;
  onLeave: () => void;
  /** the ways to add a server, before the first one */
  addFirst: ReactNode;
}) {
  const state = stateOf(host);
  return (
    <div className="host-page" data-testid="host-page-local">
      <HostHead
        host={host}
        state={state}
        startable={state.tone === "ok"}
        menu={[hostIconEntry(host, actions.onIcon)]}
      />
      {localProblems(host, actions.onTakeOver).map((problem, i) => (
        <HostProblem key={i} problem={problem} />
      ))}
      {running ? (
        <HostRunning name="this computer" running={running} stoppable onStopped={onStopped} onLeave={onLeave} />
      ) : null}
      <HostTerminals name="this computer" shells={shells} onReload={onReloadShells} onLeave={onLeave} />
      {addFirst}
      <LocalAgentList />
    </div>
  );
}

/** A server's page in Settings › Hosts: what runs there, its agents and
 *  its connection. While it is set up or cannot be used, the steps that
 *  make it ready show first, with what the current one needs. */
export function HostPage({
  host,
  running,
  onStopped,
  shells,
  onReloadShells,
  loggingIn,
  install,
  actions,
  onLeave,
}: {
  host: Host;
  running: Running[] | null;
  /** reads again what runs, after Stop */
  onStopped: () => Promise<void>;
  /** the terminals open there, and what reads them again */
  shells: Shell[];
  onReloadShells: () => Promise<Shell[]>;
  loggingIn: boolean;
  /** the last install started here, if one was */
  install: Install | undefined;
  actions: HostActions;
  /** closes Settings, for what opens elsewhere in the app */
  onLeave: () => void;
}) {
  const { trying, tried, tryAgain } = useTryAgain(host, actions.onTryAgain);
  const state = trying ? { label: "Checking…", tone: "neutral" as const } : stateOf(host);
  const { link } = host;
  const probe = link.probe;
  const linked = link.connection?.state === "ready";
  const agents = useHostAgents(host, linked && link.install !== "uninstalling");
  const installing = link.state === "logged_in" && link.install === "installing";
  useHostsEvery(installing ? 500 : null);
  const list = problems(host, { ...actions, onTryAgain: tryAgain, trying, tried }, true);
  const at = stepAt(host, list, loggingIn);
  const warnings = list.filter((p) => p.warning);
  // the server still works with the version it had
  if (install?.problem && link.install === "current") {
    warnings.unshift({
      tone: "danger",
      step: "pinrail",
      warning: true,
      text: `Pinrail could not be reinstalled: ${install.problem}`,
      action: { label: "Try again", name: `Reinstall Pinrail on ${host.name}`, onClick: actions.onInstall },
    });
  }
  const busy = link.install === "installing" || link.install === "uninstalling";
  const menu: MenuEntry[] = [
    { label: "Rename", icon: Pencil, onPick: actions.onRename },
    hostIconEntry(host, actions.onIcon),
    ...(linked
      ? [
          {
            label: "Open a terminal",
            icon: SquareTerminal,
            onPick: () => {
              onLeave();
              openTerminal({ host: host.id });
            },
          },
        ]
      : []),
    ...(link.state === "logged_in" && link.install === "current"
      ? [{ label: "Reinstall Pinrail", icon: RefreshCw, onPick: actions.onInstall }]
      : []),
    { kind: "separator" },
    ...(linked && host.kind === "ssh" && !busy
      ? [{ label: "Uninstall Pinrail…", icon: PackageX, danger: true, onPick: actions.onUninstall }]
      : []),
    { label: "Remove from Pinrail…", icon: Trash2, danger: true, onPick: actions.onRemove },
  ];
  return (
    <div className="host-page" data-testid={`host-page-${host.id}`}>
      <HostHead
        host={host}
        state={state}
        startable={linked && !busy && agents.found?.length !== 0}
        menu={menu}
        facts={
          <>
            {host.kind === "direct" ? <span>Paired with a code</span> : <span className="mono">{host.target}</span>}
            {probe?.system ? (
              <span>
                {systemName(probe.system)} {probe.arch}
              </span>
            ) : null}
          </>
        }
      />
      {at ? (
        <HostSteps
          host={host}
          at={at}
          problems={list}
          loggingIn={loggingIn}
          install={install}
          onLoginDone={actions.onLoginDone}
        />
      ) : (
        warnings.filter((p) => p.step !== "agents").map((problem, i) => <HostProblem key={i} problem={problem} />)
      )}
      {/* what ran there keeps running while the connection is down */}
      {running && (linked || running.length > 0) ? (
        <HostRunning name={host.name} running={running} stoppable={linked} onStopped={onStopped} onLeave={onLeave} />
      ) : null}
      {linked ? <HostTerminals name={host.name} shells={shells} onReload={onReloadShells} onLeave={onLeave} /> : null}
      {linked ? (
        <HostAgentList host={host} state={agents} warnings={warnings.filter((p) => p.step === "agents")} />
      ) : null}
      <HostConnection host={host} linked={linked} onChanged={actions.onChanged} />
    </div>
  );
}

/** How a server is connected: its route, the devices paired with it and
 *  the version of Pinrail there. While it is not connected, only the
 *  devices that can be unpaired show. */
function HostConnection({ host, linked, onChanged }: { host: Host; linked: boolean; onChanged: () => void }) {
  const devices = <HostDevices host={host} linked={linked} />;
  if (!linked) return devices;
  const version = host.link.probe?.host_version;
  return (
    <SettingsGroup caption="Connection">
      <HostRoute host={host} onChanged={onChanged} />
      {devices}
      {version ? (
        <div className="host-fact">
          <span className="host-fact-name">Pinrail</span>
          <span className="host-fact-value">
            {version}
            {host.link.install === "current" ? ", up to date" : null}
          </span>
        </div>
      ) : null}
    </SettingsGroup>
  );
}
